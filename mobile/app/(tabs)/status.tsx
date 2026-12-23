import React, { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { HealthDto, ProfileDto, ProfileStatusDto, ResourceSampleDto } from "../../src/contracts";
import { ApiError } from "../../src/api/client";
import { useConnection } from "../../src/connection";
import { Button, Field, Header, Label, Muted, Notice, Panel, Screen, Tag, colors } from "../../src/ui";

export default function StatusScreen(): React.JSX.Element {
  const { client, serverUrl } = useConnection();
  const [health, setHealth] = useState<HealthDto>();
  const [resources, setResources] = useState<ResourceSampleDto>();
  const [profiles, setProfiles] = useState<readonly (ProfileStatusDto & { label: string; windowsCommand: string })[]>([]);
  const [loginCommand, setLoginCommand] = useState<string>();
  const [provider, setProvider] = useState<"claude" | "codex">("claude");
  const [profileLabel, setProfileLabel] = useState("");
  const [creatingProfile, setCreatingProfile] = useState(false);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!client) return;
    setError(undefined);
    try {
      const [nextHealth, nextResources, profilePage] = await Promise.all([client.health(), client.resources(), client.profiles()]);
      setHealth(nextHealth); setResources(nextResources);
      const statuses = await Promise.all(profilePage.items.map(async (profile: ProfileDto) => {
        const [status, instructions] = await Promise.all([
          client.profileStatus(profile.id).catch(() => undefined),
          client.profileLoginInstructions(profile.id).catch(() => undefined),
        ]);
        return status && instructions ? { ...status, label: profile.label, windowsCommand: instructions.windows } : undefined;
      }));
      setProfiles(statuses.filter((status): status is ProfileStatusDto & { label: string; windowsCommand: string } => Boolean(status)));
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : "Controller status is unavailable while offline."); }
    finally { setLoading(false); }
  }, [client]);
  const createProfile = useCallback(async () => {
    if (!client || !profileLabel.trim()) return;
    setCreatingProfile(true); setError(undefined);
    try { await client.createProfile(provider, profileLabel.trim()); setProfileLabel(""); await refresh(); }
    catch (cause) { setError(cause instanceof ApiError ? cause.message : "Could not create the provider profile."); }
    finally { setCreatingProfile(false); }
  }, [client, profileLabel, provider, refresh]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  return <Screen>
    <Header title="Controller status" subtitle={serverUrl ?? "Private controller"} right={<Button title="Refresh" tone="quiet" onPress={() => void refresh()} busy={loading} />} />
    <Notice message={error} />
    <Panel>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}><Label>Connection</Label><Tag tone={error ? "bad" : health ? "good" : "warn"}>{error ? "offline" : health ? "online" : "checking"}</Tag></View>
      {health ? <Muted>Controller v{health.version} · up {formatUptime(health.uptimeSeconds)}</Muted> : null}
      {error ? <Muted>Reconnect by returning to the app while the controller is reachable. Requests will retry when you refresh.</Muted> : null}
    </Panel>
    {resources ? <Panel>
      <Label>Resources</Label>
      <Metric label="CPU" value={resources.cpuPercent} />
      <Metric label="Memory" value={resources.memoryPercent} />
      <Metric label="Disk" value={resources.diskPercent} />
      <Muted>Sampled {new Date(resources.sampledAt).toLocaleTimeString()}</Muted>
    </Panel> : null}
    <Panel>
      <Label>Agent profiles</Label>
      {profiles.length === 0 ? <Muted>No configured profiles are available.</Muted> : profiles.map((profile) => <View key={profile.profileId} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", borderTopColor: colors.line, borderTopWidth: 1, paddingTop: 10 }}><View style={{ flex: 1, gap: 6 }}><Text style={{ color: colors.text, fontWeight: "700" }}>{profile.provider} · {profile.label}</Text><Button title={profile.loggedIn ? "Show CLI sign-in command" : "Sign in on controller host"} tone="quiet" onPress={() => setLoginCommand(profile.windowsCommand)} /></View><Tag tone={profile.loggedIn ? "good" : "warn"}>{profile.loggedIn ? "signed in" : "sign-in needed"}</Tag></View>)}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button title="Claude" tone={provider === "claude" ? "accent" : "quiet"} onPress={() => setProvider("claude")} />
        <Button title="Codex" tone={provider === "codex" ? "accent" : "quiet"} onPress={() => setProvider("codex")} />
      </View>
      <Field value={profileLabel} onChangeText={setProfileLabel} placeholder="Profile label" maxLength={80} />
      <Button title="Add account profile" onPress={() => void createProfile()} disabled={!profileLabel.trim()} busy={creatingProfile} />
      {loginCommand ? <Panel style={{ backgroundColor: colors.panel2 }}><Label>Run this on the controller host</Label><Muted>{loginCommand}</Muted><Button title="Hide command" tone="quiet" onPress={() => setLoginCommand(undefined)} /></Panel> : null}
      <Muted>Sign in through the official provider CLI on the controller host. This app does not read or store provider credentials.</Muted>
    </Panel>
  </Screen>;
}

function Metric({ label, value }: { label: string; value: number }): React.JSX.Element {
  const safe = Math.max(0, Math.min(100, value));
  return <View style={{ gap: 7 }}><View style={{ flexDirection: "row", justifyContent: "space-between" }}><Muted>{label}</Muted><Text style={{ color: colors.text, fontSize: 12, fontWeight: "700" }}>{safe.toFixed(0)}%</Text></View><View style={{ height: 7, borderRadius: 8, backgroundColor: colors.panel2, overflow: "hidden" }}><View style={{ width: `${safe}%`, height: "100%", backgroundColor: safe >= 90 ? colors.danger : safe >= 75 ? colors.warning : colors.accent }} /></View></View>;
}

function formatUptime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours ? `${hours}h ${minutes}m` : `${minutes}m`;
}
