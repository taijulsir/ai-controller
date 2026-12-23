import { Tabs } from "expo-router";
import React from "react";
import { colors } from "../../src/ui";

export default function TabLayout(): React.JSX.Element {
  return <Tabs screenOptions={{
    headerShown: false, tabBarActiveTintColor: colors.accent, tabBarInactiveTintColor: colors.muted,
    tabBarStyle: { backgroundColor: "#11161d", borderTopColor: colors.line, height: 62, paddingBottom: 7, paddingTop: 7 },
    tabBarLabelStyle: { fontSize: 10, fontWeight: "700" },
  }}>
    <Tabs.Screen name="index" options={{ title: "Projects" }} />
    <Tabs.Screen name="chat" options={{ title: "Chat" }} />
    <Tabs.Screen name="changes" options={{ title: "Changes" }} />
    <Tabs.Screen name="files" options={{ title: "Files" }} />
    <Tabs.Screen name="execution" options={{ title: "Execution" }} />
    <Tabs.Screen name="runtime" options={{ title: "Runtime" }} />
    <Tabs.Screen name="preview" options={{ title: "Preview" }} />
    <Tabs.Screen name="approvals" options={{ title: "Approvals" }} />
    <Tabs.Screen name="tasks" options={{ title: "Tasks" }} />
    <Tabs.Screen name="status" options={{ title: "Status" }} />
  </Tabs>;
}
