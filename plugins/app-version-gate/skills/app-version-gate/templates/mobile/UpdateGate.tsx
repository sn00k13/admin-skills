// Expo / React Native update gate. Mount once in the root layout, above the navigator, so it
// covers every screen:
//
//   <UpdateGate apiUrl={process.env.EXPO_PUBLIC_API_URL!} appName="MyApp" />
//
// Asks the API at launch and whenever the app returns to the foreground.
//   below min     → a modal that cannot be closed, with an Update button
//   below latest  → a modal with Update and "Not now"; asked once per version
//   check fails   → nothing: being offline must never lock anyone out
// Needs: expo-application (installed version). Optional: AsyncStorage, to remember "Not now"
// across launches (pass it as `storage`).
// Copy shared/appVersion.ts next to this file (or fix the import path).
import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Application from 'expo-application';
import { readPolicy, updateState, type VersionPolicy } from './appVersion';

const TIMEOUT_MS = 8000;

/** The store build's version (e.g. "1.4.0"). Over-the-air JS updates do not change it, which is what we want. */
export const installedVersion = Application.nativeApplicationVersion ?? '0.0.0';

export interface UpdateGateColors { surface: string; text: string; textMuted: string; primary: string; onPrimary: string; border: string }

const DEFAULT_COLORS: UpdateGateColors = { surface: '#FFFFFF', text: '#111111', textMuted: '#555555', primary: '#111111', onPrimary: '#FFFFFF', border: '#E5E5E5' };

/** AsyncStorage-shaped. */
export interface GateStorage { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void> }

const DISMISSED_KEY = 'updateGate.dismissedVersion';

export async function fetchVersionPolicy(apiUrl: string): Promise<VersionPolicy | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const platform = Platform.OS === 'ios' ? 'ios' : 'android';
    const res = await fetch(`${apiUrl.replace(/\/+$/, '')}/app-version?platform=${platform}`, { signal: controller.signal });
    if (!res.ok) return null;
    const body = await res.json();
    // Accept a bare policy or one wrapped as { data: policy }.
    return readPolicy(body?.data ?? body);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function UpdateGate({ apiUrl, appName, colors = DEFAULT_COLORS, storage }: {
  apiUrl: string;
  appName: string;
  colors?: UpdateGateColors;
  storage?: GateStorage;
}) {
  const [policy, setPolicy] = useState<VersionPolicy | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);

  useEffect(() => {
    storage?.getItem(DISMISSED_KEY).then(setDismissed).catch(() => {});
  }, [storage]);

  const check = useCallback(() => {
    fetchVersionPolicy(apiUrl).then((p) => { if (p) setPolicy(p); }).catch(() => {});
  }, [apiUrl]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    check();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') check(); });
    return () => sub.remove();
  }, [check]);

  if (!policy) return null;
  const state = updateState(policy, installedVersion);
  if (state === 'ok' || (state === 'available' && dismissed === policy.latest)) return null;
  const required = state === 'required';

  const dismiss = () => {
    if (required) return;
    setDismissed(policy.latest);
    storage?.setItem(DISMISSED_KEY, policy.latest).catch(() => {});
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={dismiss}>
      <View style={styles.backdrop}>
        <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]} accessibilityViewIsModal>
          <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
            {required ? `Please update ${appName}` : 'A new version is out'}
          </Text>
          <Text style={[styles.body, { color: colors.textMuted }]}>
            {required
              ? `This version (${installedVersion}) is too old to keep working. Update to ${policy.latest} to carry on.`
              : `Version ${policy.latest} is ready. You have ${installedVersion}.`}
          </Text>
          {policy.notes.length > 0 && (
            <View style={styles.notes}>
              <Text style={[styles.notesTitle, { color: colors.text }]}>What's new in {policy.latest}</Text>
              <ScrollView style={styles.notesList}>
                {policy.notes.map((note, i) => (
                  <View key={i} style={styles.noteRow}>
                    <Text style={[styles.body, { color: colors.primary }]}>•</Text>
                    <Text style={[styles.body, styles.noteText, { color: colors.textMuted }]}>{note}</Text>
                  </View>
                ))}
              </ScrollView>
            </View>
          )}
          <View style={styles.footer}>
            {policy.storeUrl ? (
              <Pressable accessibilityRole="button" style={[styles.button, { backgroundColor: colors.primary }]}
                onPress={() => { void Linking.openURL(policy.storeUrl!); }}>
                <Text style={[styles.buttonText, { color: colors.onPrimary }]}>Update</Text>
              </Pressable>
            ) : (
              <Text style={[styles.body, { color: colors.textMuted }]}>
                Update {appName} from the {Platform.OS === 'ios' ? 'App Store' : 'Play Store'}.
              </Text>
            )}
            {!required && (
              <Pressable accessibilityRole="button" style={styles.button} onPress={dismiss}>
                <Text style={[styles.buttonText, { color: colors.text }]}>Not now</Text>
              </Pressable>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  card: { width: '100%', maxWidth: 420, borderWidth: 1, borderRadius: 8, padding: 24, gap: 8 },
  title: { fontSize: 18, fontWeight: '700' },
  body: { fontSize: 14, lineHeight: 20 },
  notes: { marginTop: 8, gap: 6 },
  notesTitle: { fontSize: 14, fontWeight: '700' },
  notesList: { maxHeight: 200 },
  noteRow: { flexDirection: 'row', gap: 8, marginBottom: 4 },
  noteText: { flex: 1 },
  footer: { marginTop: 16, gap: 8 },
  button: { minHeight: 48, borderRadius: 8, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  buttonText: { fontSize: 16, fontWeight: '600' },
});
