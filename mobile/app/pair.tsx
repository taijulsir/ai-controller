import { router } from "expo-router";
import React, { useState } from "react";
import { KeyboardAvoidingView, Platform, Text } from "react-native";
import { useConnection } from "../src/connection";
import { ApiError } from "../src/api/client";
import { Button, Field, Header, Label, Notice, Panel, Screen, styles } from "../src/ui";

export default function PairScreen(): React.JSX.Element {
  const { pair } = useConnection();
  const [server, setServer] = useState("http://127.0.0.1:47831");
  const [code, setCode] = useState("");
  const [name, setName] = useState("Developer phone");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async (): Promise<void> => {
    setBusy(true); setError(undefined);
    try { await pair(server, code.trim(), name.trim()); router.replace("/(tabs)"); }
    catch (cause) { setError(cause instanceof ApiError ? cause.message : cause instanceof Error ? cause.message : "Pairing failed."); }
    finally { setBusy(false); }
  };

  return <Screen>
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ gap: 20 }}>
      <Header title="Connect your workspace" subtitle="Pair this device with the controller running on your private network." />
      <Panel>
        <Label>Controller address</Label>
        <Field value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://controller.example" />
        <Label>One-time pairing code</Label>
        <Field value={code} onChangeText={setCode} keyboardType="number-pad" maxLength={8} placeholder="8 digit code" />
        <Label>Device name</Label>
        <Field value={name} onChangeText={setName} maxLength={80} placeholder="My phone" />
        <Notice message={error} />
        <Button title="Pair device" onPress={() => void submit()} busy={busy} disabled={code.trim().length !== 8 || !server.trim() || !name.trim()} />
      </Panel>
      <Text style={styles.muted}>Pairing codes expire after 10 minutes. Your device token is stored in the platform secure store and sent only to this controller.</Text>
    </KeyboardAvoidingView>
  </Screen>;
}
