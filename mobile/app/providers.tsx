import { useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ProjectDto } from "../src/contracts";
import { ApiError } from "../src/api/client";
import { useConnection } from "../src/connection";
import { Body, Button, Empty, Field, Header, Label, Muted, Notice, Panel, Screen, Tag, colors } from "../src/ui";

type Provider = "github" | "gitlab";
interface ProviderState { provider: Provider; available: boolean; authenticated: boolean; capabilities: string[]; message?: string }
interface Repository { id: string; fullName: string; url: string; private: boolean; description?: string }
interface RequestItem { id: string; title: string; url: string; sourceBranch: string; targetBranch: string; author: string; state: string; description?: string }
interface Page<T> { items: T[] }

export default function ProvidersScreen(): React.JSX.Element {
  const { client, token } = useConnection();
  const params = useLocalSearchParams<{ projectId?: string }>();
  const [provider, setProvider] = useState<Provider>("github");
  const [projects, setProjects] = useState<readonly ProjectDto[]>([]);
  const [projectId, setProjectId] = useState(params.projectId ?? "");
  const [states, setStates] = useState<ProviderState[]>([]);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [requests, setRequests] = useState<RequestItem[]>([]);
  const [selectedRequest, setSelectedRequest] = useState<RequestItem>();
  const [requestId, setRequestId] = useState("");
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<"private" | "public">("private");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [sourceBranch, setSourceBranch] = useState("");
  const [targetBranch, setTargetBranch] = useState("main");
  const [remote, setRemote] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const selectedProject = projects.find((item) => item.id === projectId);
  const providerState = states.find((item) => item.provider === provider);
  const providerName = provider === "github" ? "GitHub" : "GitLab";
  const baseUrl = client?.baseUrl;
  const authHeaders = useMemo<Record<string, string>>(() => token ? { authorization: `Bearer ${token}`, "content-type": "application/json" } : {} as Record<string, string>, [token]);

  const request = useCallback(async <T,>(path: string, method = "GET", body?: unknown): Promise<T> => {
    if (!baseUrl || !token) throw new ApiError(401, "Pair this device before using repository management.");
    let response: Response;
    try { response = await fetch(`${baseUrl}${path}`, { method, headers: authHeaders, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
    catch { throw new ApiError(0, "Controller is offline. Reconnect and retry."); }
    const payload = await response.json().catch(() => ({})) as { error?: { message?: string } };
    if (!response.ok) throw new ApiError(response.status, payload.error?.message ?? `Request failed (${response.status}).`);
    return payload as T;
  }, [authHeaders, baseUrl, token]);

  const refresh = useCallback(async () => {
    if (!client) return;
    setLoading(true); setError(undefined);
    try {
      const [projectPage, status] = await Promise.all([
        client.projects(), request<Page<ProviderState>>("/v1/providers/status"),
      ]);
      setProjects(projectPage.items); setStates(status.items);
      const nextProject = projectId && projectPage.items.some((item) => item.id === projectId) ? projectId : params.projectId && projectPage.items.some((item) => item.id === params.projectId) ? params.projectId : projectPage.items[0]?.id ?? "";
      setProjectId(nextProject);
      const project = projectPage.items.find((item) => item.id === nextProject);
      if (project?.remoteUrl) setRemote((current) => current || repositoryPath(project.remoteUrl!));
      const [repoPage, requestPage] = await Promise.all([
        request<Page<Repository>>(`/v1/providers/${provider}/repositories`),
        nextProject && remote.trim() ? request<Page<RequestItem>>(`/v1/projects/${encodeURIComponent(nextProject)}/requests?provider=${provider}&repository=${encodeURIComponent(remote.trim())}`) : Promise.resolve({ items: [] } as Page<RequestItem>),
      ]);
      setRepositories(repoPage.items); setRequests(requestPage.items);
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : "Provider service is unavailable."); }
    finally { setLoading(false); }
  }, [client, params.projectId, projectId, provider, request]);
  useEffect(() => { void refresh(); }, [refresh]);

  const createRepository = async (): Promise<void> => {
    setBusy(true); setError(undefined); setNotice(undefined);
    try {
      const result = await request<Repository>(`/v1/providers/${provider}/repositories`, "POST", { name: name.trim(), visibility, description: description.trim() || undefined });
      setNotice(`Created ${result.fullName} after approval.`); setName(""); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Repository creation failed."); }
    finally { setBusy(false); }
  };

  const createRequest = async (): Promise<void> => {
    if (!selectedProject) return;
    setBusy(true); setError(undefined); setNotice(undefined);
    try {
      const result = await request<RequestItem>(`/v1/projects/${encodeURIComponent(selectedProject.id)}/requests`, "POST", {
        provider, repository: remote.trim(), title: title.trim(), description: description.trim() || undefined,
        sourceBranch: sourceBranch.trim(), targetBranch: targetBranch.trim(),
      });
      setNotice(`Created request #${result.id} after approval.`); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Request creation failed."); }
    finally { setBusy(false); }
  };

  const merge = async (item: RequestItem): Promise<void> => {
    if (!selectedProject) return;
    setBusy(true); setError(undefined); setNotice(undefined);
    try {
      await request<{ merged: boolean }>(`/v1/projects/${encodeURIComponent(selectedProject.id)}/requests/${encodeURIComponent(item.id)}/merge`, "POST", { provider, repository: remote.trim(), strategy: "merge" });
      setNotice(`Merged request #${item.id} after approval.`); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Merge request failed."); }
    finally { setBusy(false); }
  };

  return <Screen>
    <Header title="Repositories" subtitle="GitHub and GitLab operations use official host CLI sign-in." />
    <Notice message={error} /><Notice message={notice} tone="info" />
    <Panel><View style={{ flexDirection: "row", gap: 8 }}>{(["github", "gitlab"] as const).map((item) => <View key={item} style={{ flex: 1 }}><Button title={item === "github" ? "GitHub" : "GitLab"} tone={provider === item ? "accent" : "quiet"} onPress={() => setProvider(item)} /></View>)}</View>
      {providerState ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Tag tone={providerState.authenticated ? "good" : providerState.available ? "warn" : "bad"}>{providerState.authenticated ? "connected" : providerState.available ? "sign-in needed" : "unavailable"}</Tag><Muted>{providerState.message ?? `${providerName} CLI ready.`}</Muted></View> : null}
      {!providerState && !loading ? <Muted>{providerName} status was not returned by the backend.</Muted> : null}
      <Button title="Refresh provider data" tone="quiet" onPress={() => void refresh()} busy={loading} />
    </Panel>
    {loading ? <Panel><Muted>Loading provider and project data…</Muted></Panel> : null}
    {!loading && !providerState?.available ? <Empty title={`${providerName} unavailable`} hint={providerState?.message ?? "The controller has not configured this provider."} /> : null}
    {providerState?.available && !providerState.authenticated ? <Empty title="Host sign-in required" hint={`On the controller host, sign in with the official ${provider === "github" ? "gh auth login" : "glab auth login"} command. Credentials stay in the provider CLI store.`} /> : null}
    {providerState?.authenticated ? <>
      <Panel><Label>Repositories</Label>{repositories.length ? repositories.map((item) => <View key={item.id} style={{ gap: 4 }}><Body>{item.fullName}</Body><Muted>{item.private ? "Private" : "Public"} · {item.url}</Muted></View>) : <Empty title="No repositories returned" hint="Create a repository below or refresh the provider list." />}
        <Field value={name} onChangeText={setName} placeholder="New repository name" autoCapitalize="none" />
        <View style={{ flexDirection: "row", gap: 8 }}><View style={{ flex: 1 }}><Button title="Private" tone={visibility === "private" ? "accent" : "quiet"} onPress={() => setVisibility("private")} /></View><View style={{ flex: 1 }}><Button title="Public" tone={visibility === "public" ? "accent" : "quiet"} onPress={() => setVisibility("public")} /></View></View>
        <Button title="Create repository · approval required" onPress={() => void createRepository()} busy={busy} disabled={!name.trim()} />
      </Panel>
      <Panel><Label>Pull / merge requests</Label><Label>Project</Label><View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{projects.map((item) => <Pressable key={item.id} onPress={() => setProjectId(item.id)}><Tag tone={item.id === projectId ? "good" : "normal"}>{item.name}</Tag></Pressable>)}</View>
        <Field value={remote} onChangeText={setRemote} placeholder="Provider namespace/repository" autoCapitalize="none" />
        {requests.length ? requests.map((item) => <View key={item.id} style={{ borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 10, gap: 4 }}><Body>#{item.id} {item.title}</Body><Muted>{item.sourceBranch} → {item.targetBranch} · {item.author} · {item.state}</Muted><Button title="Merge · approval required" tone="danger" onPress={() => void merge(item)} busy={busy} /></View>) : <Muted>No open requests for this project and remote.</Muted>}
        <Label>Request details</Label><Field value={requestId} onChangeText={setRequestId} placeholder="Request number" keyboardType="number-pad" />
        <Button title="Load request details" tone="quiet" disabled={!requestId.trim()} onPress={async () => { if (!selectedProject) return; try { const details = await request<RequestItem>(`/v1/projects/${encodeURIComponent(selectedProject.id)}/requests/${encodeURIComponent(requestId.trim())}?provider=${provider}&repository=${encodeURIComponent(remote.trim())}`); setSelectedRequest(details); } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load request details."); } }} />
        {selectedRequest ? <Panel><Body>{selectedRequest.title}</Body><Body>{selectedRequest.description || "No description."}</Body><Muted>{selectedRequest.url}</Muted></Panel> : null}
        <Field value={title} onChangeText={setTitle} placeholder="Request title" />
        <Field value={sourceBranch} onChangeText={setSourceBranch} placeholder="Source branch" autoCapitalize="none" />
        <Field value={targetBranch} onChangeText={setTargetBranch} placeholder="Target branch" autoCapitalize="none" />
        <Field value={description} onChangeText={setDescription} placeholder="Description (optional)" multiline />
        <Button title="Create pull / merge request · approval required" onPress={() => void createRequest()} busy={busy} disabled={!selectedProject || !remote.trim() || !title.trim() || !sourceBranch.trim() || !targetBranch.trim()} />
      </Panel>
    </> : null}
    {selectedProject && !remote.trim() ? <Muted>Enter the exact provider namespace/repository (for example org/service) before listing or creating requests.</Muted> : null}
  </Screen>;
}

function repositoryPath(remoteUrl: string): string {
  const cleaned = remoteUrl.trim().replace(/\.git$/i, "");
  const ssh = cleaned.match(/^[^@]+@[^:]+:([^/]+\/[^/]+)$/);
  if (ssh) return ssh[1];
  try { const parsed = new URL(cleaned); return parsed.pathname.replace(/^\//, ""); } catch { return ""; }
}
