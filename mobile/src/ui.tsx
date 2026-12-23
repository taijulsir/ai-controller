import React from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewProps } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

export const colors = {
  bg: "#0d1015", panel: "#151a22", panel2: "#1c232d", line: "#283341", text: "#f1f5f9", muted: "#8b98a8",
  accent: "#63e2bd", accentText: "#08251e", blue: "#83b8ff", danger: "#ff8585", warning: "#f4c76a",
};

export function Screen({ children, scroll = true }: React.PropsWithChildren<{ scroll?: boolean }>): React.JSX.Element {
  return <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
    {scroll ? <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">{children}</ScrollView> : <View style={styles.content}>{children}</View>}
  </SafeAreaView>;
}

export function Header({ title, subtitle, right }: { title: string; subtitle?: string; right?: React.ReactNode }): React.JSX.Element {
  return <View style={styles.header}><View style={{ flex: 1 }}><Text style={styles.eyebrow}>AI CONTROLLER / V2</Text><Text style={styles.title}>{title}</Text>{subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}</View>{right}</View>;
}

export function Panel({ children, style }: React.PropsWithChildren<ViewProps>): React.JSX.Element {
  return <View style={[styles.panel, style]}>{children}</View>;
}

export function Label({ children }: React.PropsWithChildren): React.JSX.Element { return <Text style={styles.label}>{children}</Text>; }
export function Body({ children, style }: React.PropsWithChildren<{ style?: object }>): React.JSX.Element { return <Text style={[styles.body, style]}>{children}</Text>; }
export function Muted({ children, numberOfLines }: React.PropsWithChildren<{ numberOfLines?: number }>): React.JSX.Element { return <Text style={styles.muted} numberOfLines={numberOfLines}>{children}</Text>; }

export function Field(props: TextInputProps): React.JSX.Element {
  return <TextInput placeholderTextColor={colors.muted} selectionColor={colors.accent} style={[styles.input, props.multiline && styles.multiline]} {...props} />;
}

export function Button({ title, onPress, tone = "accent", disabled = false, busy = false }: {
  title: string; onPress: () => void; tone?: "accent" | "quiet" | "danger"; disabled?: boolean; busy?: boolean;
}): React.JSX.Element {
  return <Pressable accessibilityRole="button" onPress={onPress} disabled={disabled || busy} style={[styles.button, tone === "quiet" && styles.buttonQuiet, tone === "danger" && styles.buttonDanger, (disabled || busy) && styles.disabled]}>
    {busy ? <ActivityIndicator color={tone === "accent" ? colors.accentText : colors.text} size="small" /> : <Text style={[styles.buttonText, tone !== "accent" && styles.buttonTextQuiet]}>{title}</Text>}
  </Pressable>;
}

export function Notice({ message, tone = "error" }: { message?: string; tone?: "error" | "info" }): React.JSX.Element | null {
  if (!message) return null;
  return <View style={[styles.notice, tone === "info" && styles.noticeInfo]}><Text style={[styles.noticeText, tone === "info" && { color: colors.blue }]}>{message}</Text></View>;
}

export function Empty({ title, hint }: { title: string; hint: string }): React.JSX.Element {
  return <Panel><Text style={styles.emptyTitle}>{title}</Text><Muted>{hint}</Muted></Panel>;
}

export function Tag({ children, tone = "normal" }: React.PropsWithChildren<{ tone?: "normal" | "good" | "warn" | "bad" }>): React.JSX.Element {
  const color = tone === "good" ? colors.accent : tone === "warn" ? colors.warning : tone === "bad" ? colors.danger : colors.blue;
  return <View style={styles.tag}><Text style={[styles.tagText, { color }]}>{children}</Text></View>;
}

export const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg }, content: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 32, gap: 16 },
  header: { minHeight: 82, flexDirection: "row", alignItems: "center", gap: 12 }, eyebrow: { fontSize: 10, letterSpacing: 2, color: colors.accent, fontWeight: "800", marginBottom: 6 },
  title: { color: colors.text, fontSize: 28, fontWeight: "800", letterSpacing: -0.5 }, subtitle: { color: colors.muted, marginTop: 5, fontSize: 13, lineHeight: 19 },
  panel: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: 18, padding: 16, gap: 12 },
  label: { color: colors.text, fontSize: 13, fontWeight: "700" }, body: { color: colors.text, fontSize: 14, lineHeight: 21 }, muted: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  input: { backgroundColor: colors.panel2, color: colors.text, borderWidth: 1, borderColor: colors.line, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 14 },
  multiline: { minHeight: 96, textAlignVertical: "top" }, button: { minHeight: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 16, borderRadius: 12, backgroundColor: colors.accent },
  buttonQuiet: { backgroundColor: colors.panel2, borderWidth: 1, borderColor: colors.line }, buttonDanger: { backgroundColor: "#392027", borderWidth: 1, borderColor: "#64313c" },
  buttonText: { color: colors.accentText, fontSize: 13, fontWeight: "800" }, buttonTextQuiet: { color: colors.text }, disabled: { opacity: 0.45 },
  notice: { backgroundColor: "#301b22", borderRadius: 12, borderWidth: 1, borderColor: "#5e303c", padding: 12 }, noticeInfo: { backgroundColor: "#142536", borderColor: "#294965" }, noticeText: { color: colors.danger, fontSize: 12, lineHeight: 18 },
  emptyTitle: { color: colors.text, fontSize: 16, fontWeight: "700" }, tag: { alignSelf: "flex-start", backgroundColor: colors.panel2, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 5 }, tagText: { fontSize: 10, letterSpacing: 0.4, fontWeight: "800" },
});
