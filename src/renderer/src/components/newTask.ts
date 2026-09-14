/**
 * t-566 S5 (Nicolás: "New task goes to Michael, unless I send it to a particular agent"). The form's
 * "For" field decides the path:
 *  - For = Michael (the default): the same request to god as the Monitor's dispatch box
 *    (CommandCenterPanel's dispatch: hiveSend {to:'god', act:'request'}). It writes NO card:
 *    god writes the card and picks who does it.
 *  - For = one agent: Nicolás's explicit exception, like 0.5.2's "New ticket for X". A card assigned
 *    to that agent goes on the board, THEN that agent gets a message about it. If the card cannot
 *    be written, nothing is sent.
 * Pure: the IPC calls, the clock and the id come in as dependencies, so the tests run it as is.
 */
import i18n from '@/i18n';

export interface NewTaskInput {
  title: string;
  detail: string;
  /** null = Michael (the orchestrator); otherwise the agent id the card is assigned to. */
  forAgent: string | null;
}

export interface NewTaskCard {
  id: string;
  title: string;
  description?: string;
  assignee: string;
  status: 'todo';
  dependsOn: string[];
  priority: number;
  createdAt: string;
}

export interface NewTaskDeps {
  send: (msg: { to: string; act: 'request'; subject: string; body: string }) => Promise<{ ok: boolean; error?: string }>;
  addTask: (card: NewTaskCard) => Promise<{ ok: boolean; error?: string }>;
  now: () => Date;
  newId: () => string;
  /** The subject of both messages (i18n: commandCenter.taskFromHuman). */
  subject: string;
  /** The agent's message, naming its new card (i18n: kanban.newTaskAgentBody). */
  agentBody: (id: string, title: string) => string;
}

export type NewTaskResult =
  | { ok: true; to: 'god' }
  | { ok: true; to: 'agent'; taskId: string }
  | { ok: false; to: 'god' | 'agent'; error: string; taskId?: string };

/** t-566 S5b (Kelly's S5 review): main's hive.send / hive.addTask write to disk and can THROW, which
 *  rejects the IPC. A throw is a failure like {ok:false}, so a card write that throws sends nothing. */
async function settle(call: () => Promise<{ ok: boolean; error?: string }>): Promise<{ ok: boolean; error?: string }> {
  try { return await call(); } catch (e) { return { ok: false, error: String(e) }; }
}

export async function submitNewTask(input: NewTaskInput, deps: NewTaskDeps): Promise<NewTaskResult> {
  const title = input.title.trim();
  const detail = input.detail.trim();
  if (!title) return { ok: false, to: input.forAgent ? 'agent' : 'god', error: i18n.t('agentFlow.emptyTitle') };
  const body = detail ? `${title}\n\n${detail}` : title;

  if (!input.forAgent) {
    const r = await settle(() => deps.send({ to: 'god', act: 'request', subject: deps.subject, body }));
    return r.ok ? { ok: true, to: 'god' } : { ok: false, to: 'god', error: r.error ?? i18n.t('agentFlow.notSent') };
  }

  const id = deps.newId();
  const card: NewTaskCard = {
    id, title, assignee: input.forAgent, status: 'todo', dependsOn: [], priority: 3,
    createdAt: deps.now().toISOString(), ...(detail ? { description: detail } : {})
  };
  const written = await settle(() => deps.addTask(card));
  if (!written.ok) return { ok: false, to: 'agent', error: written.error ?? i18n.t('agentFlow.cardNotWritten') }; // nothing sent
  const to = input.forAgent;
  const sent = await settle(() => deps.send({
    to, act: 'request', subject: deps.subject,
    body: detail ? `${deps.agentBody(id, title)}\n\n${detail}` : deps.agentBody(id, title)
  }));
  return sent.ok ? { ok: true, to: 'agent', taskId: id } : { ok: false, to: 'agent', error: sent.error ?? i18n.t('agentFlow.notSent'), taskId: id };
}

/** A card id the human can retype: `t-` + base-36 time + two random base-36 chars. */
export function newTaskId(now: Date, rand: () => number = Math.random): string {
  return `t-${now.getTime().toString(36)}${Math.floor(rand() * 1296).toString(36).padStart(2, '0')}`;
}
