import { Action, ActionPanel, getPreferenceValues, Icon, Widget } from "@raycast/api";
import type { ReactElement } from "react";

import {
  CardActions,
  FixQueryAction,
  loadErrorText,
  openToday,
  openUpcoming,
  SignInAction,
  signedOutText,
  useWidgetTasks,
  WidgetTaskActions,
} from "../helpers/widgets";

export default function NextTask() {
  const { onlyShow } = getPreferenceValues<Preferences.Widgets.NextTask>();
  const { data, isLoading, error, revalidate } = useWidgetTasks("today", onlyShow ?? "");
  const top = data?.signedIn ? data.tasks[0] : undefined;
  const canUndo = data?.signedIn ? data.canUndo : false;

  let title: string;
  let subtitle: string | undefined;
  let actions: ReactElement;

  if (top) {
    // Status cards draw only the subtitle in bold, so the task goes there and the small line stays empty.
    // A non-breaking space keeps the mark on the title's last line.
    title = "";
    subtitle = top.hasMore ? `${top.title}\u00a0\u207a` : top.title;
    actions = (
      <ActionPanel>
        <WidgetTaskActions task={top.task} onChange={revalidate} />
        <ActionPanel.Section>
          <CardActions onChange={revalidate} canUndo={canUndo} />
        </ActionPanel.Section>
      </ActionPanel>
    );
  } else if (!data && isLoading) {
    // Raycast shows the card while it loads, so don't claim the day is done before the tasks arrive.
    title = "Todoist";
    subtitle = "Loading your next task…";
    actions = (
      <ActionPanel>
        <Action title="Open Today in Todoist" icon={Icon.AppWindow} onAction={openToday} />
      </ActionPanel>
    );
  } else if (data && !data.signedIn) {
    ({ title, subtitle } = signedOutText);
    actions = (
      <ActionPanel>
        <SignInAction onChange={revalidate} />
      </ActionPanel>
    );
  } else if (data?.invalidQuery) {
    title = "Invalid filter query";
    subtitle = "Fix it in the extension settings";
    actions = (
      <ActionPanel>
        <FixQueryAction />
      </ActionPanel>
    );
  } else if (error && !data) {
    title = "Couldn't load tasks";
    subtitle = loadErrorText(error);
    actions = (
      <ActionPanel>
        <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
      </ActionPanel>
    );
  } else {
    title = "Done for today";
    subtitle = "See what's next in Upcoming";
    actions = (
      <ActionPanel>
        <Action title="Open Upcoming in Todoist" icon={Icon.Calendar} onAction={openUpcoming} />
        <CardActions onChange={revalidate} canUndo={canUndo} />
      </ActionPanel>
    );
  }

  // isLoading turns false once this run's fetch succeeds or fails. Ending the run on cached data would stop it
  // before the fresh tasks arrive, so a background refresh would never update the card.
  return <Widget.Status isLoading={isLoading} title={title} subtitle={subtitle} actions={actions} />;
}
