import { getPreferenceValues } from "@raycast/api";

import { openFilter, openToday, openUpcoming, TODAY_QUERY, useWidgetTasks } from "../helpers/widgets";
import { TaskListCard } from "../helpers/TaskListCard";

export default function TodayByPriority() {
  const { onlyShow } = getPreferenceValues<Preferences.Widgets.TodayByPriority>();
  const result = useWidgetTasks("today", onlyShow ?? "");

  return (
    <TaskListCard
      result={result}
      open={
        onlyShow?.trim()
          ? { title: "Open Filter in Todoist", onAction: () => openFilter(`(${TODAY_QUERY}) & (${onlyShow.trim()})`) }
          : { title: "Open Today in Todoist", onAction: openToday }
      }
      empty={{
        title: "Done for today",
        subtitle: "See what's next in Upcoming",
        open: { title: "Open Upcoming in Todoist", onAction: openUpcoming },
      }}
    />
  );
}
