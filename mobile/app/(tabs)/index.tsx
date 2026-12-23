import { router } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { CreateProjectRequest, ProjectDto } from "../../src/contracts";
import { useConnection } from "../../src/connection";
import { ApiError } from "../../src/api/client";
import { Body, Button, Empty, Field, Header, Label, Muted, Notice, Panel, Screen, Tag, colors, styles } from "../../src/ui";

export default function ProjectsScreen(): React.JSX.Element {
  const { client, disconnect, serverUrl } = useConnection();
  const [projects, setProjects] = useState<readonly ProjectDto[]>([]);
  const [selected, setSelected] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [kind, setKind] = useState<"register" | "clone">("register");
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!client) return;
    setLoading(true); setError(undefined);
    try {
      const result = await client.projects();
      setProjects(result.items);
      setSelected((current) => current && result.items.some((project) => project.id === current) ? current : result.items[0]?.id);
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : "Could not load projects. Check the connection and retry."); }
    finally { setLoading(false); }
  }, [client]);
  useEffect(() => { void refresh(); }, [refresh]);

  const create = async (): Promise<void> => {
    if (!client) return;
    setBusy(true); setError(undefined);
    const body: CreateProjectRequest = kind === "register"
      ? { kind, name: name.trim(), path: path.trim() }
      : { kind, name: name.trim(), url: url.trim() };
    try {
      const created = await client.createProject(body);
      setName(""); setPath(""); setUrl("");
      await refresh(); setSelected(created.id);
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : "Project operation failed."); }
    finally { setBusy(false); }
  };

  const archive = async (project: ProjectDto): Promise<void> => {
    if (!client) return;
    setBusy(true); setError(undefined);
    try { await client.archiveProject(project.id); await refresh(); }
    catch (cause) { setError(cause instanceof ApiError ? cause.message : "Archive failed."); }
    finally { setBusy(false); }
  };
  const unregister = async (project: ProjectDto): Promise<void> => {
    if (!client) return;
    setBusy(true); setError(undefined);
    try { await client.unregisterProject(project.id); await refresh(); }
    catch (cause) { setError(cause instanceof ApiError ? cause.message : "Unregister failed."); }
    finally { setBusy(false); }
  };

  const active = projects.find((project) => project.id === selected);
  return <Screen>
    <Header title="Projects" subtitle={serverUrl ? new URL(serverUrl).host : "Private controller"} right={<Button title="Disconnect" tone="quiet" onPress={() => void disconnect()} />} />
    <Notice message={error} />
    {loading ? <Panel><Muted>Loading projects…</Muted></Panel> : projects.length === 0 ? <Empty title="No projects registered" hint="Register a local Git folder or clone a repository into the controller projects root." /> : null}
    {projects.map((project) => <Pressable key={project.id} onPress={() => setSelected(project.id)} accessibilityRole="button">
      <Panel style={selected === project.id ? { borderColor: colors.accent } : undefined}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <Text style={styles.label}>{project.name}</Text><Tag>{project.defaultBranch ?? "Git"}</Tag>
        </View>
        <Muted numberOfLines={2}>{project.path}</Muted>
      </Panel>
    </Pressable>)}
    {active ? <Panel>
      <Label>Project workspace</Label>
      <Body>{active.name} is selected. Read Git status, inspect changes, or start an agent conversation.</Body>
      <Button title="Open chat" onPress={() => router.push({ pathname: "/(tabs)/chat", params: { projectId: active.id } })} />
      <Button title="Review changes" tone="quiet" onPress={() => router.push({ pathname: "/(tabs)/changes", params: { projectId: active.id } })} />
      <Button title="GitHub / GitLab" tone="quiet" onPress={() => router.push({ pathname: "/providers", params: { projectId: active.id } })} />
      <View style={{ flexDirection: "row", gap: 10 }}>
        <View style={{ flex: 1 }}><Button title="Archive" tone="quiet" onPress={() => void archive(active)} disabled={busy} /></View>
        <View style={{ flex: 1 }}><Button title="Unregister" tone="danger" onPress={() => void unregister(active)} disabled={busy} /></View>
      </View>
      <Muted>Unregistering keeps the files. Physical deletion requires a separate approval flow.</Muted>
    </Panel> : null}
    <Panel>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <View style={{ flex: 1 }}><Button title="Register folder" tone={kind === "register" ? "accent" : "quiet"} onPress={() => setKind("register")} /></View>
        <View style={{ flex: 1 }}><Button title="Clone URL" tone={kind === "clone" ? "accent" : "quiet"} onPress={() => setKind("clone")} /></View>
      </View>
      <Label>Project name</Label><Field value={name} onChangeText={setName} placeholder="Workspace name" />
      {kind === "register" ? <><Label>Existing folder path</Label><Field value={path} onChangeText={setPath} autoCapitalize="none" autoCorrect={false} placeholder="C:\\Projects\\service" /></> : <><Label>HTTPS or SSH URL</Label><Field value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://github.com/org/repo.git" /></>}
      <Button title={kind === "register" ? "Register project" : "Clone project"} onPress={() => void create()} busy={busy} disabled={!name.trim() || (kind === "register" ? !path.trim() : !url.trim())} />
    </Panel>
  </Screen>;
}
