import { getPreferenceValues } from "@raycast/api";

import { openFilter, useWidgetTasks } from "../helpers/widgets";
import { TaskListCard } from "../helpers/TaskListCard";

export default function FilteredTasks() {
  const { filterQuery } = getPreferenceValues<Preferences.Widgets.FilteredTasks>();
  const result = useWidgetTasks("any", filterQuery);

  return (
    <TaskListCard
      result={result}
      open={{ title: "Open Filter in Todoist", onAction: () => openFilter(filterQuery) }}
      empty={{ title: "No tasks match", subtitle: "Nothing open for this filter" }}
    />
  );
}
