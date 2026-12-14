import { Action, ActionPanel, Icon, Widget } from "@raycast/api";

import {
  CardActions,
  FixQueryAction,
  loadErrorText,
  SignInAction,
  signedOutText,
  TaskRow,
  useWidgetTasks,
} from "./widgets";

type OpenAction = { title: string; onAction: () => Promise<void> };

/** The card Today by Priority and Filtered Tasks share: rows, title first, by priority. */
export function TaskListCard({
  result,
  open,
  empty,
}: {
  result: ReturnType<typeof useWidgetTasks>;
  open: OpenAction;
  empty: { title: string; subtitle: string; open?: OpenAction };
}) {
  const { data, isLoading, error, revalidate } = result;
  const tasks = data?.signedIn ? data.tasks : [];
  const canUndo = data?.signedIn ? data.canUndo : false;

  let emptyState = <Widget.EmptyState title={empty.title} subtitle={empty.subtitle} />;
  const primary = tasks.length || !empty.open ? open : empty.open;
  let actions = (
    <ActionPanel>
      <Action title={primary.title} icon={Icon.AppWindow} onAction={primary.onAction} />
      <CardActions onChange={revalidate} canUndo={canUndo} />
    </ActionPanel>
  );

  if (!data && isLoading) {
    // Raycast shows the card while it loads, so don't claim the day is done before the tasks arrive.
    emptyState = <Widget.EmptyState title="Todoist" subtitle="Loading tasks…" />;
  } else if (data && !data.signedIn) {
    emptyState = <Widget.EmptyState title={signedOutText.title} subtitle={signedOutText.subtitle} />;
    actions = (
      <ActionPanel>
        <SignInAction onChange={revalidate} />
      </ActionPanel>
    );
  } else if (data?.invalidQuery) {
    emptyState = <Widget.EmptyState title="Invalid filter query" subtitle="Fix it in the extension settings" />;
    actions = (
      <ActionPanel>
        <FixQueryAction />
      </ActionPanel>
    );
  } else if (error && !data) {
    // After a failed refresh, cached tasks stay visible; the error shows only when there are none.
    emptyState = <Widget.EmptyState title="Couldn't load tasks" subtitle={loadErrorText(error)} />;
    actions = (
      <ActionPanel>
        <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
      </ActionPanel>
    );
  }

  return (
    <Widget.List isLoading={isLoading} layout={Widget.List.Layout.Rows} actions={actions}>
      {emptyState}
      {tasks.map((item) => (
        <TaskRow key={item.task.id} item={item} onChange={revalidate} />
      ))}
    </Widget.List>
  );
}
