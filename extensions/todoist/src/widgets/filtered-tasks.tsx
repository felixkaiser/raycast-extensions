import { getPreferenceValues } from "@raycast/api";

import { openToday, useWidgetTasks } from "../helpers/widgets";
import { TaskListCard } from "../helpers/TaskListCard";

export default function FilteredTasks() {
  const { filterQuery } = getPreferenceValues<Preferences.Widgets.FilteredTasks>();
  const result = useWidgetTasks("any", filterQuery);

  return (
    <TaskListCard
      result={result}
      open={{ title: "Open Todoist", onAction: openToday }}
      empty={{ title: "No tasks match", subtitle: "Nothing open for this filter" }}
    />
  );
}
