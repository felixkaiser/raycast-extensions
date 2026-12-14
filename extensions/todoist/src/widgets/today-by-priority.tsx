import { getPreferenceValues } from "@raycast/api";

import { openToday, openUpcoming, useWidgetTasks } from "../helpers/widgets";
import { TaskListCard } from "../helpers/TaskListCard";

export default function TodayByPriority() {
  const { onlyShow } = getPreferenceValues<Preferences.Widgets.TodayByPriority>();
  const result = useWidgetTasks("today", onlyShow ?? "");

  return (
    <TaskListCard
      result={result}
      open={{ title: "Open Today in Todoist", onAction: openToday }}
      empty={{
        title: "Done for today",
        subtitle: "See what's next in Upcoming",
        open: { title: "Open Upcoming in Todoist", onAction: openUpcoming },
      }}
    />
  );
}
