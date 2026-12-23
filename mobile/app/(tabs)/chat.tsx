import { useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Pressable, Text, View } from "react-native";
import type { ConversationDto, MessageDto, ProfileDto, ProjectDto, ServerEvent } from "../../src/contracts";
import { ApiError } from "../../src/api/client";
import { useConnection } from "../../src/connection";
import { Body, Button, Empty, Field, Header, Label, Muted, Notice, Panel, Screen, Tag, colors, styles } from "../../src/ui";

export default function ChatScreen(): React.JSX.Element {
  const { client } = useConnection();
  const params = useLocalSearchParams<{ projectId?: string }>();
  const [projects, setProjects] = useState<readonly ProjectDto[]>([]);
  const [profiles, setProfiles] = useState<readonly ProfileDto[]>([]);
  const [conversations, setConversations] = useState<readonly ConversationDto[]>([]);
  const [projectId, setProjectId] = useState(params.projectId ?? "");
  const [profileId, setProfileId] = useState("");
  const [conversationId, setConversationId] = useState("");
  const [messages, setMessages] = useState<readonly MessageDto[]>([]);
  const [draft, setDraft] = useState("");
  const [streamText, setStreamText] = useState("");
  const [taskId, setTaskId] = useState<string>();
  const activeTask = useRef<string | undefined>(undefined);
  const sending = useRef(false);
  const buffered = useRef(new Map<string, string>());
  const lastSeq = useRef(0);
  const [socketState, setSocketState] = useState<"connecting" | "open" | "closed" | "error">("connecting");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  const refresh = useCallback(async () => {
    if (!client) return;
    setLoading(true); setError(undefined);
    try {
      const [projectPage, profilePage] = await Promise.all([client.projects(), client.profiles()]);
      setProjects(projectPage.items); setProfiles(profilePage.items);
      const nextProject = params.projectId && projectPage.items.some((item) => item.id === params.projectId) ? params.projectId : projectId || projectPage.items[0]?.id || "";
      const nextProfile = profileId || profilePage.items[0]?.id || "";
      setProjectId(nextProject); setProfileId(nextProfile);
      if (nextProject) {
        const conversationPage = await client.conversations(nextProject);
        setConversations(conversationPage.items);
        const nextConversation = conversationId && conversationPage.items.some((item) => item.id === conversationId) ? conversationId : conversationPage.items[0]?.id || "";
        setConversationId(nextConversation);
      }
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : "Could not load chat workspace."); }
    finally { setLoading(false); }
  }, [client, conversationId, params.projectId, profileId, projectId]);
  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!client) return;
    let stop: (() => void) | undefined;
    let active = true;
    const connect = (): void => {
      stop?.();
      stop = client.connectEvents(lastSeq.current, (event: ServerEvent) => {
        lastSeq.current = event.seq;
        if (event.type === "agent.text" && typeof (event.data as { text?: unknown }).text === "string") {
          const text = (event.data as { text: string }).text;
          if (event.taskId && event.taskId === activeTask.current) setStreamText((current) => current + text);
          else if (event.taskId && sending.current) buffered.current.set(event.taskId, (buffered.current.get(event.taskId) ?? "") + text);
        }
        if (event.type === "task.status" && event.taskId === activeTask.current) {
          const task = (event.data as { task?: { status?: string } }).task;
          if (task?.status && ["succeeded", "failed", "cancelled", "interrupted"].includes(task.status)) {
            activeTask.current = undefined; setTaskId(undefined); sending.current = false;
            if (conversationId) void client.messages(conversationId).then((page) => setMessages(page.items)).catch(() => {});
          }
        }
      }, setSocketState);
    };
    connect();
    const subscription = AppState.addEventListener("change", (state) => { if (active && state === "active") connect(); });
    return () => { active = false; subscription.remove(); stop?.(); };
  }, [client, conversationId]);

  useEffect(() => {
    if (!client || !conversationId) { setMessages([]); return; }
    setError(undefined);
    void client.messages(conversationId).then((page) => setMessages(page.items)).catch((cause) => setError(cause instanceof ApiError ? cause.message : "History is unavailable."));
  }, [client, conversationId]);

  const createConversation = async (): Promise<void> => {
    if (!client || !projectId || !profileId) return;
    setBusy(true); setError(undefined);
    try {
      const conversation = await client.createConversation(projectId, profileId, "Developer chat");
      setConversations((current) => [conversation, ...current]); setConversationId(conversation.id); setMessages([]);
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : "Could not start conversation."); }
    finally { setBusy(false); }
  };

  const send = async (): Promise<void> => {
    if (!client || !conversationId || !draft.trim() || taskId) return;
    setBusy(true); setError(undefined); setStreamText(""); sending.current = true;
    try {
      const accepted = await client.addMessage(conversationId, draft.trim());
      setDraft(""); activeTask.current = accepted.taskId; setTaskId(accepted.taskId);
      const earlyText = buffered.current.get(accepted.taskId);
      if (earlyText) { setStreamText(earlyText); buffered.current.delete(accepted.taskId); }
      const page = await client.messages(conversationId);
      setMessages(page.items);
    } catch (cause) { sending.current = false; setError(cause instanceof ApiError ? cause.message : "Message could not be sent."); }
    finally { setBusy(false); }
  };

  const cancel = async (): Promise<void> => {
    if (!client || !taskId) return;
    try { await client.cancelTask(taskId); activeTask.current = undefined; setTaskId(undefined); sending.current = false; }
    catch (cause) { setError(cause instanceof ApiError ? cause.message : "Cancellation failed."); }
  };

  const selectedProject = projects.find((item) => item.id === projectId);
  const selectedProfile = profiles.find((item) => item.id === profileId);
  return <Screen>
    <Header title="AI chat" subtitle="Persistent conversations with live output." right={<Tag tone={socketState === "open" ? "good" : socketState === "error" ? "bad" : "warn"}>{socketState}</Tag>} />
    <Notice message={error} />
    {loading ? <Panel><Muted>Loading projects, profiles and conversations…</Muted></Panel> : null}
    <Panel>
      <Label>Project</Label>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{projects.map((project) => <Pressable key={project.id} onPress={() => { setProjectId(project.id); setConversationId(""); }}><Tag tone={project.id === projectId ? "good" : "normal"}>{project.name}</Tag></Pressable>)}</View>
      <Label>Provider and account</Label>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{profiles.map((profile) => <Pressable key={profile.id} onPress={() => setProfileId(profile.id)}><Tag tone={profile.id === profileId ? "good" : "normal"}>{profile.provider} · {profile.label}</Tag></Pressable>)}</View>
      {selectedProject && selectedProfile ? <Muted>{selectedProject.name} · {selectedProfile.provider} / {selectedProfile.label}</Muted> : null}
      {profiles.length === 0 ? <Empty title="No agent profile" hint="Create an account profile in the controller before starting a chat." /> : null}
      <View style={{ flexDirection: "row", gap: 8 }}>
        {conversations.slice(0, 4).map((conversation) => <Pressable key={conversation.id} onPress={() => setConversationId(conversation.id)}><Tag tone={conversation.id === conversationId ? "good" : "normal"}>{conversation.title || "Conversation"}</Tag></Pressable>)}
        {conversations.length === 0 ? <Muted>No conversation history for this project.</Muted> : null}
      </View>
      <Button title="New conversation" tone="quiet" onPress={() => void createConversation()} disabled={!projectId || !profileId} busy={busy && !taskId} />
    </Panel>
    <Panel style={{ minHeight: 250 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}><Label>Conversation</Label>{taskId ? <Tag tone="warn">running</Tag> : null}</View>
      {!conversationId ? <Empty title="Start a conversation" hint="Choose a project and account, then create a conversation." /> : null}
      {messages.map((message) => <View key={message.id} style={{ gap: 4, paddingVertical: 4 }}><Text style={{ color: colors.accent, fontSize: 10, textTransform: "uppercase", fontWeight: "800" }}>{message.role}</Text><Body>{message.content}</Body></View>)}
      {taskId && streamText ? <View style={{ gap: 4, paddingVertical: 4 }}><Text style={{ color: colors.accent, fontSize: 10, textTransform: "uppercase", fontWeight: "800" }}>assistant · live</Text><Body>{streamText}</Body></View> : null}
      {conversationId && messages.length === 0 && !taskId ? <Muted>Your next prompt will begin this conversation.</Muted> : null}
      <Field value={draft} onChangeText={setDraft} placeholder="Ask about this project…" multiline maxLength={100_000} />
      {taskId ? <Button title="Cancel task" tone="danger" onPress={() => void cancel()} /> : <Button title="Send prompt" onPress={() => void send()} busy={busy} disabled={!conversationId || !draft.trim()} />}
    </Panel>
  </Screen>;
}
