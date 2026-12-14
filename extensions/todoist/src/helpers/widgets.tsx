import crypto from "crypto";
import fs from "fs/promises";
import path from "path";

import {
  Action,
  ActionPanel,
  Color,
  environment,
  Icon,
  LocalStorage,
  open,
  openExtensionPreferences,
  Widget,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import axios from "axios";
import { addDays, format, isSameDay, isThisYear } from "date-fns";
import { useCallback, useEffect, useRef } from "react";
import removeMarkdown from "remove-markdown";

import { DateOrString, Task, updateTask, User } from "../api";

import { displayTime, getToday, isExactTimeTask, isOverdue, parseDay } from "./dates";
import { priorities } from "./priorities";
import { rescheduleDuePayload } from "./repeat";
import { getTaskAppUrl, getTaskUrl } from "./tasks";
import { isTodoistInstalled } from "../hooks/useIsTodoistInstalled";
import { authorizeTodoist, forgetTodoistToken, getTodoistApi, usesPersonalToken } from "./withTodoistApi";

export type WidgetTask = {
  task: Task;
  title: string;
  /** The task has a description, subtasks or comments that the card doesn't show. */
  hasMore: boolean;
  /** The due time today, or the day for a task due on another day. */
  when?: { text: string; overdue: boolean };
};

type WidgetData =
  | { signedIn: false }
  | { signedIn: true; tasks: WidgetTask[]; invalidQuery?: boolean; canUndo: boolean };

/** The task a widget completed last, and its due date if it repeats, since completing moves it to the next date. */
type LastCompleted = { id: string; due?: DateOrString; at: number };
const LAST_COMPLETED_KEY = "widget-last-completed";
const UNDO_WINDOW = 15 * 60_000;

/** Bumped after every change a widget makes, so the other visible Todoist widgets reload too. */
const CHANGED_KEY = "widget-tasks-changed";

/**
 * How long the cards reuse one Todoist answer. Cards that ask at the same moment share one request (see `shared`), so
 * this only covers a card that starts just after the others' answer arrived; every opening and check asks again.
 */
const SHARED_MAX_AGE = 1_000;
/**
 * How often a visible card checks Todoist. Raycast keeps a hidden card's widget running for five seconds and doesn't
 * say when the card is shown again, so a quick reopen shows tasks up to this old.
 */
const POLL_INTERVAL = 10_000;
/**
 * How long cards wait for another card's request before asking Todoist themselves, such as when Raycast stopped that
 * card before its answer arrived.
 */
const LOCK_TIMEOUT = 5_000;
/** Today's and overdue tasks, as in Todoist's Today view, leaving out tasks assigned to others. */
export const TODAY_QUERY = "(today | overdue | deadline before: tomorrow) & !assigned to: others";
/**
 * Where the cards share their Todoist answers, one file per request. Raycast's `Cache` reads its list of keys only
 * when a card starts, so a card wouldn't see the answers other cards store under new keys; files are read fresh.
 */
const sharedDir = path.join(environment.supportPath, "widget-answers");

function httpStatus(error: unknown) {
  return axios.isAxiosError(error) ? error.response?.status : undefined;
}

async function readAnswer<T>(file: string) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as { at: number; value: T };
  } catch {
    return undefined;
  }
}

/** Creating a directory fails when it already exists, so only one card at a time gets the lock. */
const tryLock = (lock: string) =>
  fs.mkdir(lock).then(
    () => true,
    () => false,
  );

/**
 * Runs `load` at most once per `maxAge` for all visible cards. The cards start together when Raycast opens and then
 * check Todoist together, so one card asks while the others wait for its answer. When Todoist rate-limits the
 * request, fails, or can't be reached, the last result stays on the cards instead of an error.
 */
async function shared<T>(key: string, load: () => Promise<T>, maxAge = SHARED_MAX_AGE): Promise<T> {
  const file = path.join(sharedDir, crypto.createHash("sha1").update(key).digest("hex"));
  const last = await readAnswer<T>(file);
  if (last && Date.now() - last.at < maxAge) return last.value;

  const lock = `${file}.lock`;
  await fs.mkdir(sharedDir, { recursive: true });
  let locked = await tryLock(lock);
  if (!locked) {
    // Wait for the request in flight, and take only its answer, never an older one.
    const since = Math.floor((await fs.stat(lock).catch(() => undefined))?.mtimeMs ?? 0);
    while (Date.now() - since < LOCK_TIMEOUT) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      // The answer is saved before the lock goes, so read it after checking the lock.
      const held = await fs.stat(lock).then(
        () => true,
        () => false,
      );
      const answer = await readAnswer<T>(file);
      if (answer && answer.at >= since) return answer.value;
      if (!held) break;
    }
    // Its request failed, or the card that took the lock stopped before it finished.
    await fs.rm(lock, { recursive: true, force: true });
    locked = await tryLock(lock);
  }

  try {
    const at = Date.now();
    const value = await load();
    await fs.mkdir(sharedDir, { recursive: true });
    await fs.writeFile(file, JSON.stringify({ at, value }));
    return value;
  } catch (error) {
    const status = httpStatus(error);
    if (last && (!status || status === 429 || status >= 500)) return last.value;
    throw error;
  } finally {
    if (locked) await fs.rm(lock, { recursive: true, force: true });
  }
}

/** The card's subtitle when tasks couldn't load and none are cached yet. */
export function loadErrorText(error: Error) {
  return httpStatus(error) === 429 ? "Todoist asked to wait, retrying soon" : "Check your connection, then refresh";
}

/** "Yesterday", "Tomorrow" or "12 Dec": short enough to leave room for the title on a narrow card. */
function shortDay(date: string) {
  const day = parseDay(date);
  if (isSameDay(day, addDays(getToday(), -1))) return "Yesterday";
  if (isSameDay(day, addDays(getToday(), 1))) return "Tomorrow";
  return format(day, isThisYear(day) ? "d MMM" : "d MMM yyyy");
}

function when(task: Task, use12Hour: boolean): WidgetTask["when"] {
  if (!task.due) return undefined;
  if (!isSameDay(parseDay(task.due.date), getToday())) {
    return { text: shortDay(task.due.date), overdue: isOverdue(task.due.date) };
  }
  if (isExactTimeTask(task)) return { text: displayTime(task.due.date, use12Hour), overdue: false };
  return undefined;
}

/** Highest priority first, then by due day (overdue first, undated last), then timed tasks by time, then Todoist's order. */
function compareTasks(a: Task, b: Task) {
  if (a.priority !== b.priority) return b.priority - a.priority;
  const aDay = a.due ? parseDay(a.due.date).getTime() : Infinity;
  const bDay = b.due ? parseDay(b.due.date).getTime() : Infinity;
  if (aDay !== bDay) return aDay < bDay ? -1 : 1;
  const aTime = a.due && isExactTimeTask(a) ? new Date(a.due.date).getTime() : Infinity;
  const bTime = b.due && isExactTimeTask(b) ? new Date(b.due.date).getTime() : Infinity;
  if (aTime !== bTime) return aTime < bTime ? -1 : 1;
  return a.day_order - b.day_order;
}

/** The open tasks matching a Todoist filter, up to one page of 200, or null when Todoist can't parse it. */
async function filterTasks(query: string) {
  try {
    const { data } = await getTodoistApi().get<{ results: Task[] }>("/tasks/filter", {
      params: { query, limit: 200 },
    });
    return data.results;
  } catch (error) {
    if (httpStatus(error) === 400) return null;
    throw error;
  }
}

async function readLastCompleted() {
  const stored = await LocalStorage.getItem<string>(LAST_COMPLETED_KEY);
  const entry = stored ? (JSON.parse(stored) as LastCompleted) : undefined;
  return entry && Date.now() - entry.at < UNDO_WINDOW ? entry : undefined;
}

/**
 * `scope: "today"` narrows the Today view with an optional query; `scope: "any"` runs the query as is.
 * Asks Todoist only for the tasks the card can show, never the whole account.
 * Returns `signedIn: false` instead of starting a sign-in, which widgets may only do from an action.
 */
async function loadTasks(scope: "today" | "any", query: string): Promise<WidgetData> {
  if (!(await authorizeTodoist({ interactive: false }))) return { signedIn: false };

  const canUndo = !!(await readLastCompleted());
  const q = query.trim();
  // Todoist's filter endpoint doesn't support commas (several lists in one filter) and silently returns nothing.
  if ((scope === "any" && !q) || q.includes(",")) return { signedIn: true, tasks: [], invalidQuery: true, canUndo };

  try {
    const use12Hour = await shared(
      "time-format",
      async () => (await getTodoistApi().get<User>("/user")).data.time_format === 1,
      24 * 60 * 60_000,
    );
    const fullQuery = scope === "today" ? (q ? `(${TODAY_QUERY}) & (${q})` : TODAY_QUERY) : q;
    const tasks = await shared(`tasks:${fullQuery}`, () => filterTasks(fullQuery));
    if (!tasks) return { signedIn: true, tasks: [], invalidQuery: true, canUndo };
    // Open subtasks name their parents, which get the ⁺ mark like tasks with a description or comments.
    // The ⁺ mark may lag a minute behind, which saves a request on most checks.
    const parents = await shared(
      "parents",
      async () => {
        const subtasks = (await filterTasks("subtask")) ?? [];
        return [...new Set(subtasks.map((t) => t.parent_id))];
      },
      60_000,
    );
    const withChildren = new Set(parents);

    return {
      signedIn: true,
      canUndo,
      tasks: [...tasks]
        .sort(compareTasks)
        .slice(0, 12)
        .map((task) => ({
          task,
          title: removeMarkdown(task.content),
          hasMore: !!task.description.trim() || withChildren.has(task.id) || (task.note_count ?? 0) > 0,
          when: when(task, use12Hour),
        })),
    };
  } catch (error) {
    const status = httpStatus(error);
    if (status === 401 || status === 403) {
      // A revoked sign-in: forget it so Sign In starts fresh. A personal token has to be fixed in the settings.
      if (!usesPersonalToken) await forgetTodoistToken();
      return { signedIn: false };
    }
    throw error;
  }
}

export function useWidgetTasks(scope: "today" | "any", query: string) {
  const result = useCachedPromise(loadTasks, [scope, query], {
    // Widgets can't show a toast on their own, so the card shows the error instead.
    onError: () => {},
  });

  const { revalidate } = result;
  const seen = useRef<string | undefined>(undefined);

  useEffect(() => {
    const fromTodoist = setInterval(revalidate, POLL_INTERVAL);
    // Local storage is shared by the extension's widgets, so a cheap local check catches changes made in another card.
    const fromOtherCards = setInterval(async () => {
      const changed = (await LocalStorage.getItem<string>(CHANGED_KEY)) ?? "";
      if (seen.current !== undefined && changed !== seen.current) revalidate();
      seen.current = changed;
    }, 3_000);
    return () => {
      clearInterval(fromTodoist);
      clearInterval(fromOtherCards);
    };
  }, [revalidate]);

  // Actions call this after changing a task: reload this card and tell the others.
  const refresh = useCallback(async () => {
    const changed = String(Date.now());
    seen.current = changed;
    await fs.rm(sharedDir, { recursive: true, force: true });
    await LocalStorage.setItem(CHANGED_KEY, changed);
    revalidate();
  }, [revalidate]);

  return { ...result, revalidate: refresh };
}

async function openInTodoist(appUrl: string, webUrl: string) {
  await open((await isTodoistInstalled()) ? appUrl : webUrl);
}

export const openToday = () => openInTodoist("todoist://today", "https://app.todoist.com/app/today");
export const openUpcoming = () => openInTodoist("todoist://upcoming", "https://app.todoist.com/app/upcoming");
/** Opens Todoist's search for a filter query, so a filtered card leads to the same tasks it shows. */
export const openFilter = (query: string) =>
  openInTodoist(
    `todoist://search?query=${encodeURIComponent(query)}`,
    `https://app.todoist.com/app/search/${encodeURIComponent(query)}`,
  );

type Refresh = () => void;

/** The task's actions. A click opens the task in Todoist, where one more click checks it off. */
export function WidgetTaskActions({ task, onChange }: { task: Task; onChange: Refresh }) {
  async function complete() {
    await getTodoistApi().post(`/tasks/${task.id}/close`);
    const entry: LastCompleted = {
      id: task.id,
      due: task.due?.is_recurring ? { string: task.due.string, date: task.due.date } : undefined,
      at: Date.now(),
    };
    await LocalStorage.setItem(LAST_COMPLETED_KEY, JSON.stringify(entry));
    onChange();
  }

  async function reschedule(string: "today" | "tomorrow" | "next week") {
    await updateTask({ id: task.id, due: rescheduleDuePayload(task, { string }) });
    onChange();
  }

  async function setPriority(priority: number) {
    await updateTask({ id: task.id, priority });
    onChange();
  }

  return (
    <ActionPanel.Section title={removeMarkdown(task.content)}>
      <Action
        title="Open in Todoist"
        icon="todoist.png"
        onAction={() => openInTodoist(getTaskAppUrl(task.id), getTaskUrl(task.id))}
      />
      <Action
        title="Complete Task"
        icon={Icon.CheckCircle}
        shortcut={{ modifiers: ["cmd"], key: "return" }}
        onAction={complete}
      />
      <ActionPanel.Submenu title="Reschedule" icon={Icon.Calendar}>
        <Action title="Today" icon={Icon.Sun} onAction={() => reschedule("today")} />
        <Action title="Tomorrow" icon={Icon.Sunrise} onAction={() => reschedule("tomorrow")} />
        <Action title="Next Week" icon={Icon.Calendar} onAction={() => reschedule("next week")} />
      </ActionPanel.Submenu>
      <ActionPanel.Submenu title="Set Priority" icon={Icon.LevelMeter}>
        {priorities.map(({ value, name, color, icon }) => (
          <Action
            key={value}
            title={name}
            icon={{ source: icon, tintColor: color }}
            onAction={() => setPriority(value)}
          />
        ))}
      </ActionPanel.Submenu>
    </ActionPanel.Section>
  );
}

/** Undo Complete, while there is a recent one, Refresh and Todoist's filter guide, shared by all three cards. */
export function CardActions({ onChange, canUndo }: { onChange: Refresh; canUndo: boolean }) {
  async function undo() {
    const entry = await readLastCompleted();
    if (!entry) return;
    // Completing a repeating task only moved it to its next date, so undo moves it back.
    if (entry.due) await updateTask({ id: entry.id, due: entry.due });
    else await getTodoistApi().post(`/tasks/${entry.id}/reopen`);
    await LocalStorage.removeItem(LAST_COMPLETED_KEY);
    onChange();
  }

  return (
    <>
      {canUndo && (
        <Action title="Undo Complete" icon={Icon.Undo} shortcut={{ modifiers: ["cmd"], key: "z" }} onAction={undo} />
      )}
      <Action
        title="Refresh"
        icon={Icon.ArrowClockwise}
        shortcut={{ modifiers: ["cmd"], key: "r" }}
        onAction={onChange}
      />
      <FilterHelpAction />
    </>
  );
}

/** With a personal token, Todoist rejected it; otherwise nobody has signed in, or the sign-in was revoked. */
export const signedOutText = usesPersonalToken
  ? { title: "Todoist token rejected", subtitle: "Update it in the extension settings" }
  : { title: "Signed out", subtitle: "Sign in to see your tasks" };

export function SignInAction({ onChange }: { onChange: Refresh }) {
  if (usesPersonalToken) {
    return <Action title="Update Todoist Token" icon={Icon.Key} onAction={openExtensionPreferences} />;
  }
  return (
    <Action
      title="Sign in to Todoist"
      icon={Icon.Person}
      onAction={async () => {
        await authorizeTodoist({ interactive: true });
        onChange();
      }}
    />
  );
}

const FILTER_HELP_URL = "https://www.todoist.com/help/articles/introduction-to-filters-V98wIH";

/** Opens the settings with the filter fields, and Todoist's filter guide. Widget settings can't hold links. */
export function FixQueryAction() {
  return (
    <>
      <Action title="Fix Filter Query" icon={Icon.Gear} onAction={openExtensionPreferences} />
      <FilterHelpAction />
    </>
  );
}

export function FilterHelpAction() {
  return <Action.OpenInBrowser title="Todoist Filter Help" icon={Icon.QuestionMarkCircle} url={FILTER_HELP_URL} />;
}

/** The rows the two list widgets share: title first, then the ⁺ mark and the time or day. */
export function TaskRow({ item, onChange }: { item: WidgetTask; onChange: Refresh }) {
  const priority = priorities.find((p) => p.value === item.task.priority);
  const accessories: Widget.Accessory[] = [];
  if (item.hasMore) accessories.push({ text: "\u207a", tooltip: "More in Todoist" });
  if (item.when) {
    accessories.push({ text: item.when.overdue ? { value: item.when.text, color: Color.Red } : item.when.text });
  }

  return (
    <Widget.List.Item
      id={item.task.id}
      title={item.title}
      icon={{
        value: { source: Icon.Circle, tintColor: priority?.color },
        tooltip: priority?.name ?? "Priority 4",
      }}
      accessories={accessories}
      actions={
        <ActionPanel>
          <WidgetTaskActions task={item.task} onChange={onChange} />
        </ActionPanel>
      }
    />
  );
}
