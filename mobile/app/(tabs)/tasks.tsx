import React, { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { TaskDto } from "../../src/contracts";
import { ApiError } from "../../src/api/client";
import { useConnection } from "../../src/connection";
import { Button, Empty, Header, Muted, Notice, Panel, Screen, Tag, colors } from "../../src/ui";

export default function TasksScreen(): React.JSX.Element {
  const { client } = useConnection();
  const [tasks, setTasks] = useState<readonly TaskDto[]>([]);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string>();

  const refresh = useCallback(async () => {
    if (!client) return;
    setLoading(true); setError(undefined);
    try { setTasks((await client.tasks()).items); }
    catch (cause) { setError(cause instanceof ApiError ? cause.message : "Task history is unavailable while offline."); }
    finally { setLoading(false); }
  }, [client]);
  useEffect(() => { void refresh(); }, [refresh]);

  const cancel = async (task: TaskDto): Promise<void> => {
    if (!client) return;
    setBusy(task.id); setError(undefined);
    try { await client.cancelTask(task.id); await refresh(); }
    catch (cause) { setError(cause instanceof ApiError ? cause.message : "Task could not be cancelled."); }
    finally { setBusy(undefined); }
  };
  const retry = async (task: TaskDto): Promise<void> => {
    if (!client) return;
    setBusy(task.id); setError(undefined);
    try { await client.retryTask(task.id); await refresh(); }
    catch (cause) { setError(cause instanceof ApiError ? cause.message : "Task could not be retried."); }
    finally { setBusy(undefined); }
  };

  return <Screen>
    <Header title="Task history" subtitle="Queued, running and completed work from the controller." right={<Button title="Refresh" tone="quiet" onPress={() => void refresh()} busy={loading} />} />
    <Notice message={error} />
    {loading ? <Panel><Muted>Loading task history…</Muted></Panel> : tasks.length === 0 ? <Empty title="No tasks yet" hint="Tasks appear here after an agent prompt or Git action is submitted." /> : null}
    {tasks.map((task) => {
      const active = task.status === "running" || task.status === "queued";
      const failed = task.status === "failed" || task.status === "interrupted";
      const tone = active ? "warn" : failed ? "bad" : task.status === "succeeded" ? "good" : "normal";
      return <Panel key={task.id}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}><Text style={{ color: colors.text, fontWeight: "800", flex: 1 }}>{task.kind}</Text><Tag tone={tone}>{task.status}</Tag></View>
        <Muted>{task.id} · {new Date(task.createdAt).toLocaleString()}</Muted>
        {task.error ? <Notice message={task.error} /> : null}
        {active ? <Button title="Cancel task" tone="danger" onPress={() => void cancel(task)} busy={busy === task.id} disabled={Boolean(busy)} /> : null}
        {failed ? <Button title="Retry task" onPress={() => void retry(task)} busy={busy === task.id} disabled={Boolean(busy)} /> : null}
      </Panel>;
    })}
  </Screen>;
}
