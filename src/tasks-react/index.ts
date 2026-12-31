/**
 * The screens for `/tasks`: the work list and one task's page, over the routes
 * from `createTaskRoutes`. Callback- and link-driven, so any router mounts them.
 * The app adds its own rows with `renderPayload` and the page's children.
 */
export { createTaskClient, TaskRequestError, type TaskAction, type TaskClient, type TaskListData } from './client'
export { useLiveRead, type LiveRead } from './use-live-read'
export { TaskList, type TaskListProps } from './task-list'
export { TaskPage, type TaskPageProps } from './task-page'
