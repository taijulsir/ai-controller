import { Redirect } from "expo-router";
import React from "react";
import { ActivityIndicator, View } from "react-native";
import { useConnection } from "../src/connection";
import { colors } from "../src/ui";

export default function IndexRoute(): React.JSX.Element {
  const { loading, token } = useConnection();
  if (loading) return <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: "center", justifyContent: "center" }}><ActivityIndicator color={colors.accent} /></View>;
  return <Redirect href={token ? "/(tabs)" : "/pair"} />;
}
