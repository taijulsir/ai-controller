import React, { useCallback, useEffect, useState } from "react";
import { useConnection } from "../../src/connection";
import { ApiError } from "../../src/api/client";
import type { ExecutionCapabilityDto } from "../../src/contracts";
import { Body, Button, Empty, Header, Muted, Notice, Panel, Screen, Tag } from "../../src/ui";

export default function ExecutionScreen(): React.JSX.Element {
  const { client } = useConnection(); const [capabilities, setCapabilities] = useState<ExecutionCapabilityDto>(); const [loading, setLoading] = useState(true); const [error, setError] = useState<string>();
  const refresh = useCallback(async () => { if (!client) { setLoading(false); return; } setLoading(true); setError(undefined); try { setCapabilities(await client.executionCapabilities()); } catch (cause) { setError(cause instanceof ApiError ? cause.message : "Capability status is unavailable."); } finally { setLoading(false); } }, [client]);
  useEffect(() => { void refresh(); }, [refresh]);
  return <Screen><Header title="Secure execution" subtitle="AI changes, approved commands, and terminal access" /><Notice message={error} />
    {!client ? <Empty title="Offline" hint="Reconnect to read execution capability status." /> : null}
    {loading ? <Panel><Muted>Checking execution controls…</Muted></Panel> : null}
    {capabilities ? <><Panel><Tag tone="warn">FAIL-CLOSED</Tag><Body>{capabilities.reason}</Body></Panel>
      <Panel><Tag tone="warn">AI editing {capabilities.aiEdit}</Tag><Body>AI tasks remain read-only. Claude and Codex cannot write files or launch commands through the controller.</Body></Panel>
      <Panel><Tag tone="warn">Command broker {capabilities.commandBroker}</Tag><Body>Build, test and development commands require an exact approved request and an OS-enforced project sandbox. No supported sandbox adapter is provisioned on this Windows host.</Body></Panel>
      <Panel><Tag tone="warn">Remote terminal {capabilities.terminal}</Tag><Body>Terminal access needs a PTY helper, explicit authorization, and reauthentication. A privileged terminal can bypass application Git approval controls.</Body></Panel>
      <Button title="Refresh capability status" tone="quiet" onPress={() => void refresh()} /></> : null}
  </Screen>;
}
