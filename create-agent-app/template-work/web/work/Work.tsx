import { Button } from '@tangle-network/ui/primitives'
import { createTaskClient, TaskList, TaskPage } from '@tangle-network/agent-app/tasks-react'
import type { Approval, BillDetails } from '../../src/work/bill-rules'
import { BillActions, BillFigures, BillForm } from './Bill'
import { CompanyPage, viewHref } from './company'

const params = new URL(location.href).searchParams

/** The list, one piece of work, or the form that starts one. The address says which, so any of them can be sent as a link. */
export function Work() {
  const taskId = params.get('task')
  const adding = params.get('add') === 'bill'
  const all = params.has('all')
  return (
    <CompanyPage title={adding ? 'Add a bill' : 'Work'} action={(company) => !taskId && !adding && company.role !== 'viewer'
      && <Button type="button" onClick={() => location.assign(viewHref('work', { company: company.id, add: 'bill' }))}>Add a bill</Button>}>
      {(company) => {
        const base = `/api/companies/${company.id}`
        const filesUrl = `${base}/files`
        const client = createTaskClient(`${base}/tasks`)
        const list = (query: Record<string, string> = {}) => viewHref('work', { company: company.id, ...query })
        const taskHref = (id: string) => list({ task: id })
        if (adding) return <BillForm filesUrl={filesUrl} action="Add it" onSave={async (input, requestId) => location.assign(taskHref((await client.start('bill', input, requestId)).id))} onCancel={() => location.assign(list())} />
        if (!taskId) return <>
          <TaskList client={client} hrefFor={(task) => taskHref(task.id)} all={all} empty={<>
            <p className="font-medium text-foreground">{all ? 'There is no work yet.' : 'Nothing is open.'}</p>
            <p className="mt-1 max-w-prose">{company.role === 'viewer' ? 'Bills appear here when an editor adds them.'
              : 'Add a supplier’s bill here, or give one to the chat. The app checks that it adds up and is not a repeat, then an owner or admin approves it.'}</p>
          </>} />
          <a href={list(all ? {} : { all: '1' })} className="inline-block px-4 py-3 text-sm underline sm:px-5">{all ? 'Only open work' : 'Finished work too'}</a>
        </>
        return <>
          <a href={list()} className="inline-block px-4 py-3 text-sm underline sm:px-5">All work</a>
          <TaskPage client={client} taskId={taskId}
            renderPayload={(run, page) => <BillFigures bill={run.payload as Approval} file={(page.details as BillDetails).file} filesUrl={filesUrl} />}>
            {(page, refresh) => <BillActions page={page} filesUrl={filesUrl} hrefFor={taskHref}
              onSave={(input) => client.act(taskId, { action: 'change', input }).then(() => undefined).finally(refresh)} />}
          </TaskPage>
        </>
      }}
    </CompanyPage>
  )
}
