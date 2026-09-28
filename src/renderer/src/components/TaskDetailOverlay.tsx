import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '@/store/store';
import { TaskDetail, useLedgerTasks, refreshHiveTasks, type HiveTask } from './TasksKanban';
import { OffloadDialog } from './OffloadDialog';

/**
 * App-wide host for the task detail: whoever calls store.openTaskDetail(id) —
 * a kanban card, the sticky note on an agent's strip card, a floor prop —
 * gets the SAME big overlay rendered over the office floor. Keeps its own
 * 5s ledger poll so an open detail stays fresh while the god edits cards.
 */

const POLL_MS = 5000;

export function TaskDetailOverlay() {
  const taskDetailId = useStore((s) => s.taskDetailId);
  const closeTaskDetail = useStore((s) => s.closeTaskDetail);
  const agents = useStore((s) => s.agents);
  const restorable = useStore((s) => s.restorableAgents);
  // t-516 C1: the shared ledger, subscribed ONLY while a card is open (a closed
  // overlay does not poll, as before). parseTasks NORMALIZES (the ledger is a
  // hand-written file; cards may lack dependsOn/priority/etc.), and a raw card
  // without dependsOn crashed the detail once. The shared ledger only ever holds
  // parsed cards, so TaskDetail is never fed unparsed entries.
  const [tasks, setTasks] = useLedgerTasks(!!taskDetailId);
  const refresh = refreshHiveTasks;
  const [offloading, setOffloading] = useState(false);
  // t-895: the Teams sidebar's peer card can start an offload too. It hands the store the card
  // and the machine rather than mounting a second dialog, so there is still exactly one.
  const offloadTo = useStore((s) => s.offloadTo);
  const clearOffload = useStore((s) => s.clearOffload);
  // t-798: whether the Teams layer is on at all. Asked once per open card, not per render.
  const [teamsOn, setTeamsOn] = useState(false);
  useEffect(() => {
    if (!taskDetailId) { setOffloading(false); return; }
    void window.cth.teamsSnapshot().then((s) => setTeamsOn(s?.enabled === true)).catch(() => setTeamsOn(false));
  }, [taskDetailId]);

  if (!taskDetailId) return null;
  const task = tasks.find((t) => t.id === taskDetailId);
  if (!task) return null;

  const nameFor = (id?: string): string | undefined =>
    id ? (agents.find((a) => a.id === id)?.name ?? restorable.find((a) => a.id === id)?.name ?? id) : undefined;

  // Moving a card writes ONE field. Operate on the RAW ledger (the same pattern
  // as TasksKanban.dismissTask), never on the display-parsed state: parseTasks
  // NORMALIZES, so re-serializing it turns a hand-written `priority: "high"`
  // into the number 3 and grafts `dependsOn: []` onto a card that spells the key
  // `deps`. Those are real values, so they survive the merge in hive.writeTasks
  // and land on disk — a status change quietly rewriting the god's cards.
  const move = async (status: HiveTask['status']) => {
    const next = tasks.map((t) => (t.id === task.id ? { ...t, status } : t));
    setTasks(next); // optimistic
    try {
      const result = await window.cth.hivePatchTask(task.id, { status });
      if (!result.ok) void refresh();
    } catch { void refresh(); }
  };

  const assign = () => {
    // Route through the Command Center's dispatch box (which mails the god —
    // the human never writes into a worker's inbox directly).
    const st = useStore.getState();
    const desc = task.description?.trim() ? task.description.trim() : '(no description)';
    st.requestDispatchSeed(`Task: ${task.title}\nContext: ${desc}\n`);
    // t-503: select + focus the god, then his monitor tab (openGodTab owns that order).
    st.openGodTab('floor');
    closeTaskDetail();
  };

  return (
    <>
      <TaskDetail
        task={task}
        all={tasks}
        assigneeName={nameFor(task.assignee)}
        onMove={(s) => void move(s)}
        onAssign={assign}
        // t-798: the action appears only once the Teams layer is actually on — the same
        // "layer off ⇒ zero UI" contract TeamsSidebarSection keeps. A button whose only
        // possible outcome is a refusal is worse than no button.
        onOffload={teamsOn ? () => setOffloading(true) : undefined}
        onClose={closeTaskDetail}
      />
      {(offloading || offloadTo) && (
        <OffloadDialog cardId={task.id} cardTitle={task.title} initialPeerId={offloadTo ?? undefined}
          onClose={() => { setOffloading(false); clearOffload(); }} />
      )}
    </>
  );
}
