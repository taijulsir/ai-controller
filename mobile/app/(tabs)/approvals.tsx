import React, { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { ApprovalDto, ProjectDto } from "../../src/contracts";
import { ApiError } from "../../src/api/client";
import { useConnection } from "../../src/connection";
import { Body, Button, Empty, Header, Label, Muted, Notice, Panel, Screen, Tag, colors } from "../../src/ui";

export default function ApprovalsScreen(): React.JSX.Element {
  const { client } = useConnection();
  const [approvals, setApprovals] = useState<readonly ApprovalDto[]>([]);
  const [projects, setProjects] = useState<readonly ProjectDto[]>([]);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string>();

  const refresh = useCallback(async () => {
    if (!client) return;
    setLoading(true); setError(undefined);
    try {
      const [pending, projectPage] = await Promise.all([client.approvals(), client.projects()]);
      setApprovals(pending.items); setProjects(projectPage.items);
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : "Approvals are unavailable while offline."); }
    finally { setLoading(false); }
  }, [client]);
  useEffect(() => { void refresh(); }, [refresh]);

  const decide = async (approval: ApprovalDto, decision: "approve" | "deny"): Promise<void> => {
    if (!client) return;
    setBusyId(approval.id); setError(undefined);
    try { await client.decideApproval(approval.id, approval.bindingHash, decision); await refresh(); }
    catch (cause) { setError(cause instanceof ApiError ? cause.message : "The approval decision was not accepted."); }
    finally { setBusyId(undefined); }
  };
  const projectName = (id?: string): string => projects.find((project) => project.id === id)?.name ?? id ?? "No project";

  return <Screen>
    <Header title="Approvals" subtitle="Review the exact operation before it runs." right={<Button title="Refresh" tone="quiet" onPress={() => void refresh()} busy={loading} />} />
    <Notice message={error} />
    {loading ? <Panel><Muted>Loading approval requests…</Muted></Panel> : approvals.length === 0 ? <Empty title="Nothing waiting" hint="New sensitive Git and project operations appear here with their exact arguments." /> : null}
    {approvals.map((approval) => <Panel key={approval.id}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}><Text style={{ color: colors.text, fontSize: 17, fontWeight: "800" }}>{approval.action}</Text><Tag tone="warn">pending</Tag></View>
      <Body>Project · {projectName(approval.projectId)}</Body>
      <Muted>Expires {new Date(approval.expiresAt).toLocaleString()} · operator {approval.authorizedOperatorId}</Muted>
      <Label>Exact operation arguments</Label>
      <Text selectable style={{ color: "#cbd6e3", backgroundColor: "#0e1319", borderColor: colors.line, borderWidth: 1, borderRadius: 10, padding: 12, fontFamily: "monospace", fontSize: 11, lineHeight: 17 }}>{formatArguments(approval.arguments)}</Text>
      {approval.reason ? <Notice message={approval.reason} /> : null}
      <View style={{ flexDirection: "row", gap: 10 }}>
        <View style={{ flex: 1 }}><Button title="Approve" onPress={() => void decide(approval, "approve")} busy={busyId === approval.id} disabled={Boolean(busyId)} /></View>
        <View style={{ flex: 1 }}><Button title="Deny" tone="danger" onPress={() => void decide(approval, "deny")} busy={busyId === approval.id} disabled={Boolean(busyId)} /></View>
      </View>
    </Panel>)}
  </Screen>;
}

function formatArguments(value: unknown): string {
  try { return JSON.stringify(value, null, 2) ?? "{}"; } catch { return "Arguments are unavailable."; }
}
