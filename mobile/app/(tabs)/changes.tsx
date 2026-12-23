import { useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { BranchDto, DiffDto, GitLogEntryDto, ProjectDto, ProjectStatusDto } from "../../src/contracts";
import { ApiError } from "../../src/api/client";
import { useConnection } from "../../src/connection";
import { Body, Button, Empty, Field, Header, Label, Muted, Notice, Panel, Screen, Tag, colors } from "../../src/ui";

export default function ChangesScreen(): React.JSX.Element {
  const { client } = useConnection();
  const params = useLocalSearchParams<{ projectId?: string }>();
  const [projects, setProjects] = useState<readonly ProjectDto[]>([]);
  const [projectId, setProjectId] = useState(params.projectId ?? "");
  const [status, setStatus] = useState<ProjectStatusDto>();
  const [diff, setDiff] = useState<readonly DiffDto[]>([]);
  const [branches, setBranches] = useState<readonly BranchDto[]>([]);
  const [history, setHistory] = useState<readonly GitLogEntryDto[]>([]);
  const [commitMessage, setCommitMessage] = useState("");
  const [prTitle, setPrTitle] = useState("");
  const [branchName, setBranchName] = useState("");
  const [targetBranch, setTargetBranch] = useState("");
  const [discardPath, setDiscardPath] = useState("");
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!client) return;
    setLoading(true); setError(undefined);
    try {
      const page = await client.projects(); setProjects(page.items);
      const nextId = params.projectId && page.items.some((item) => item.id === params.projectId) ? params.projectId : projectId || page.items[0]?.id || "";
      setProjectId(nextId);
      if (nextId) {
        const [nextStatus, nextDiff, nextBranches, nextHistory] = await Promise.all([
          client.projectStatus(nextId), client.projectDiff(nextId), client.branches(nextId), client.projectLog(nextId),
        ]);
        setStatus(nextStatus); setDiff(nextDiff.items); setBranches(nextBranches.items); setHistory(nextHistory.items);
      }
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : "Could not load Git status."); }
    finally { setLoading(false); }
  }, [client, params.projectId, projectId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const runAction = async (action: "commit" | "push" | "force-push" | "pr" | "branch" | "branch-delete" | "switch" | "merge" | "rebase" | "discard", args: Record<string, string | number | boolean | null>): Promise<void> => {
    if (!client || !projectId) return;
    setBusy(true); setNotice(undefined); setError(undefined);
    try {
      const accepted = await client.gitAction(projectId, action, args);
      setNotice(`${action} queued as task ${accepted.taskId}. Sensitive operations appear in Approvals for a decision.`);
      await refresh();
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : `${action} failed.`); }
    finally { setBusy(false); }
  };

  const selected = projects.find((project) => project.id === projectId);
  return <Screen>
    <Header title="Git changes" subtitle="Inspect the working tree and request approved Git actions." />
    <Notice message={error} /><Notice message={notice} tone="info" />
    <Panel><Label>Project</Label><View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{projects.map((project) => <Pressable key={project.id} onPress={() => setProjectId(project.id)}><Tag tone={project.id === projectId ? "good" : "normal"}>{project.name}</Tag></Pressable>)}</View></Panel>
    {loading ? <Panel><Muted>Loading repository state…</Muted></Panel> : null}
    {!loading && !selected ? <Empty title="Select a project" hint="Git operations always target an explicit project." /> : null}
    {status ? <Panel>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}><Label>{status.branch ?? "Detached HEAD"}</Label><Tag tone={status.clean ? "good" : "warn"}>{status.clean ? "clean" : `${status.changedFiles} changed`}</Tag></View>
      <Muted>{status.ahead} ahead · {status.behind} behind</Muted>
      <Button title="Refresh" tone="quiet" onPress={() => void refresh()} busy={loading} />
    </Panel> : null}
    {selected ? <Panel><Label>Working tree diff</Label>{diff.length ? diff.map((entry, index) => <View key={`${entry.path ?? "diff"}-${index}`} style={{ gap: 6 }}><Muted>{entry.path ?? "Working tree"}</Muted><Text selectable style={{ color: "#c9d4e2", fontFamily: "monospace", fontSize: 11, lineHeight: 17 }}>{entry.diff || "No textual diff for this change."}</Text></View>) : <Muted>No working tree diff is available.</Muted>}</Panel> : null}
    {branches.length ? <Panel><Label>Branches</Label>{branches.map((branch) => <View key={branch.name} style={{ flexDirection: "row", justifyContent: "space-between" }}><Body>{branch.current ? "● " : ""}{branch.name}</Body>{branch.current ? <Tag tone="good">current</Tag> : null}</View>)}</Panel> : null}
    {history.length ? <Panel><Label>Recent history</Label>{history.slice(0, 8).map((entry) => <View key={entry.hash} style={{ gap: 2 }}><Text style={{ color: colors.blue, fontSize: 11, fontFamily: "monospace" }}>{entry.hash.slice(0, 9)}</Text><Body>{entry.subject}</Body><Muted>{entry.author} · {new Date(entry.authoredAt).toLocaleDateString()}</Muted></View>)}</Panel> : null}
    <Panel>
      <Label>Git actions</Label>
      <Field value={commitMessage} onChangeText={setCommitMessage} placeholder="Commit message" />
      <Button title="Commit changes · approval required" onPress={() => void runAction("commit", { message: commitMessage.trim() })} disabled={!projectId || !commitMessage.trim()} busy={busy} />
      <Button title="Push · approval required" tone="quiet" onPress={() => void runAction("push", { remote: "origin", branch: status?.branch ?? "current" })} disabled={!projectId || !status?.branch} busy={busy} />
      <Button title="Force push with lease · approval required" tone="danger" onPress={() => void runAction("force-push", { remote: "origin", branch: status?.branch ?? "current", forceWithLease: true })} disabled={!projectId || !status?.branch} busy={busy} />
      <Field value={prTitle} onChangeText={setPrTitle} placeholder="Pull request title" />
      <Button title="Create pull request · approval required" tone="quiet" onPress={() => void runAction("pr", { title: prTitle.trim(), base: selected?.defaultBranch ?? "main" })} disabled={!projectId || !prTitle.trim()} busy={busy} />
      <Field value={branchName} onChangeText={setBranchName} placeholder="New branch name" autoCapitalize="none" />
      <Button title="Create branch" tone="quiet" onPress={() => void runAction("branch", { name: branchName.trim() })} disabled={!projectId || !branchName.trim()} busy={busy} />
      <Field value={targetBranch} onChangeText={setTargetBranch} placeholder="Target branch or ref" autoCapitalize="none" />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}><Button title="Switch" tone="quiet" onPress={() => void runAction("switch", { branch: targetBranch.trim() })} disabled={!projectId || !targetBranch.trim()} busy={busy} /></View>
        <View style={{ flex: 1 }}><Button title="Merge · approval" tone="quiet" onPress={() => void runAction("merge", { branch: targetBranch.trim() })} disabled={!projectId || !targetBranch.trim()} busy={busy} /></View>
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}><Button title="Rebase · approval" tone="quiet" onPress={() => void runAction("rebase", { onto: targetBranch.trim() })} disabled={!projectId || !targetBranch.trim()} busy={busy} /></View>
        <View style={{ flex: 1 }}><Button title="Delete branch · approval" tone="danger" onPress={() => void runAction("branch-delete", { branch: targetBranch.trim() })} disabled={!projectId || !targetBranch.trim()} busy={busy} /></View>
      </View>
      <Field value={discardPath} onChangeText={setDiscardPath} placeholder="Changed path to discard" autoCapitalize="none" />
      <Button title="Discard path · approval required" tone="danger" onPress={() => void runAction("discard", { path: discardPath.trim() })} disabled={!projectId || !discardPath.trim()} busy={busy} />
    </Panel>
    <Muted>Commit, push, merge, rebase, discard and pull-request operations require an explicit approval before execution. A queued task may remain pending while the operator decides.</Muted>
  </Screen>;
}
