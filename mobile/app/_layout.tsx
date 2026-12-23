import { Stack } from "expo-router";
import React from "react";
import { StatusBar } from "expo-status-bar";
import { ConnectionProvider } from "../src/connection";
import { colors } from "../src/ui";

export default function RootLayout(): React.JSX.Element {
  return <ConnectionProvider>
    <StatusBar style="light" />
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }} />
  </ConnectionProvider>;
}
