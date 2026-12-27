import { Button } from '@tangle-network/ui/primitives'
import { createTaskClient, TaskList, TaskPage } from '@tangle-network/agent-app/tasks-react'
import type { BillDetails } from '../../src/work/bill-rules'
import { BillForm, BillView } from './Bill'
import { CompanyPage, viewHref } from './company'

const params = new URL(location.href).searchParams

/** The list, one piece of work, or the form that starts one. The address says which, so any of them can be sent as a link. */
export function Work() {
  const taskId = params.get('task')
  const adding = params.get('add') === 'bill'
  return (
    <CompanyPage title={adding ? 'Add a bill' : 'Work'} view="work" action={(company) => !taskId && !adding && company.role !== 'viewer'
      && <Button type="button" onClick={() => location.assign(viewHref('work', { company: company.id, add: 'bill' }))}>Add a bill</Button>}>
      {(company) => {
        const base = `/api/companies/${company.id}`
        const client = createTaskClient(`${base}/tasks`)
        const taskHref = (id: string) => viewHref('work', { company: company.id, task: id })
        if (adding) return <BillForm filesUrl={`${base}/files`} action="Add it" onSave={async (input, requestId) => location.assign(taskHref((await client.start('bill', input, requestId)).id))} />
        if (!taskId) return <TaskList client={client} hrefFor={(task) => taskHref(task.id)} all={params.has('all')} empty="Nothing is open. Add a bill, or give one to the chat." />
        return <>
          <a href={viewHref('work', { company: company.id })} className="inline-block px-4 py-3 text-sm underline sm:px-5">All work</a>
          <TaskPage client={client} taskId={taskId}>
            {(page, refresh) => <BillView details={page.details as BillDetails} filesUrl={`${base}/files`} canChange={page.role !== 'view' && page.task.open}
              onSave={async (input) => { await client.act(taskId, { action: 'change', input }); refresh() }} />}
          </TaskPage>
        </>
      }}
    </CompanyPage>
  )
}
