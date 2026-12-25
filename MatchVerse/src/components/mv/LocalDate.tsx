import { NativeModules, Pressable, View, Platform } from 'react-native';
import { Text, TextInput } from './Typography';
import { useState } from 'react';
import { ui } from './Guide';
export function LocalDate({ value, set }: { value: string; set: (v: string) => void }) {
  const [fallback, manual] = useState(Platform.OS !== 'android');
  async function pick(time: boolean) {
    const initial = Date.parse(value.replace(' ', 'T')) || Date.now() + 3600000;
    try {
      const ms = await NativeModules.MatchTools.pick(time, initial);
      if (ms == null) return;
      const at = new Date(ms);
      set(new Date(ms - at.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' '));
    } catch {
      manual(true);
    }
  }
  return fallback ? (
    <TextInput
      accessibilityLabel="Local date and time"
      style={ui.field}
      placeholder="YYYY-MM-DD HH:mm"
      value={value}
      onChangeText={set}
    />
  ) : (
    <View style={ui.row}>
      {['Date', 'Time'].map((field, i) => (
        <Pressable key={field} style={[ui.box, { flex: 1 }]} onPress={() => pick(!!i)}>
          <Text style={ui.muted}>{field}</Text>
          <Text style={ui.link}>{value.split(' ')[i] || 'Select'}</Text>
        </Pressable>
      ))}
    </View>
  );
}
