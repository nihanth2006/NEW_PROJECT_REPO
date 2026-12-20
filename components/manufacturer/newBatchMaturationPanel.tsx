import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { Burgundy, Fonts, Radii } from '@/constants/theme';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import {
  addObservation, completeMaturation, loadPreservation, parseOptionalNumber,
  type NewPreservationObservation, type NewPreservationRecord,
} from '@/services/newPreservationRecordService';

/** Maturation record for one batch: recipe-captured requirements, inspection observations, completion. Finished stock cannot be released until it is complete. */
export default function NewBatchMaturationPanel({ batchId, onChanged }: { batchId: string; onChanged?: () => void }) {
  const showToast = useAppStore((s) => s.showToast);
  const [record, setRecord] = useState<NewPreservationRecord | null>(null);
  const [obs, setObs] = useState<NewPreservationObservation[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState(''); const [temp, setTemp] = useState(''); const [ph, setPh] = useState(''); const [hum, setHum] = useState('');
  const [notes, setNotes] = useState(''); const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await loadPreservation(batchId);
    setLoadError(r.error ?? null); setRecord(r.record); setObs(r.observations);
  }, [batchId]);
  useEffect(() => { void load(); }, [load]);

  const submit = async () => {
    const t = parseOptionalNumber(temp), p = parseOptionalNumber(ph), h = parseOptionalNumber(hum);
    if (!t.ok || !p.ok || !h.ok) { showToast('Temperature, pH and humidity must be numbers or left blank.'); return; }
    setBusy(true);
    const res = await addObservation({ batchId, text: text.trim(), temperatureC: t.value, humidityPct: h.value, ph: p.value, containerOk: null });
    setBusy(false);
    if (res.error) { showToast(res.error); return; }
    setText(''); setTemp(''); setPh(''); setHum(''); await load(); onChanged?.();
  };
  const finish = async () => {
    setBusy(true); const res = await completeMaturation(batchId, notes.trim()); setBusy(false);
    if (res.error) { showToast(res.error); return; }
    showToast('Maturation completed. The batch can now go through QC.'); setNotes(''); await load(); onChanged?.();
  };

  if (loadError) return <Text style={styles.warn}>Maturation record unavailable: {loadError}</Text>;
  if (!record) return <Text style={styles.muted}>No maturation record for this batch.</Text>;
  const req = record.requirements;
  const done = record.status === 'MATURATION_COMPLETE';
  return (
    <View style={styles.box}>
      <Text style={styles.title}>Maturation record · {done ? `completed ${record.completedOn}` : 'in progress'}</Text>
      <Text style={styles.muted}>Approved recipe requirements: {req.processNotes ? req.processNotes : 'process notes not specified'}
        {' · shelf life '}{req.shelfLifeDays != null ? `${req.shelfLifeDays} days` : 'not specified'}
        {' · maturation '}{req.maturationDays != null ? `${req.maturationDays} days` : 'not specified'}</Text>
      {obs.length === 0 ? <Text style={styles.muted}>No inspection observations recorded yet.</Text> : null}
      {obs.map((o) => (
        <Text key={o.id} style={styles.muted}>
          {o.observedOn}: {o.observation}{o.temperatureC != null ? ` · ${o.temperatureC}°C` : ''}{o.phValue != null ? ` · pH ${o.phValue}` : ''}{o.humidityPct != null ? ` · ${o.humidityPct}% RH` : ''}
        </Text>
      ))}
      {done ? (record.completionNotes ? <Text style={styles.muted}>Notes: {record.completionNotes}</Text> : null) : (
        <View style={{ gap: 8 }}>
          <TextInput value={text} onChangeText={setText} placeholder="Inspection observation (required)" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
          <View style={styles.row}>
            <TextInput value={temp} onChangeText={setTemp} placeholder="Temp °C (optional)" keyboardType="decimal-pad" placeholderTextColor={Burgundy.creamMuted} style={[styles.input, { flex: 1 }]} />
            <TextInput value={ph} onChangeText={setPh} placeholder="pH (optional)" keyboardType="decimal-pad" placeholderTextColor={Burgundy.creamMuted} style={[styles.input, { flex: 1 }]} />
            <TextInput value={hum} onChangeText={setHum} placeholder="RH % (optional)" keyboardType="decimal-pad" placeholderTextColor={Burgundy.creamMuted} style={[styles.input, { flex: 1 }]} />
          </View>
          <Button title="Add observation" compact loading={busy} onPress={submit} />
          <TextInput value={notes} onChangeText={setNotes} placeholder="Completion notes (optional)" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
          <Button title="Mark maturation complete" compact variant="secondary" loading={busy} onPress={finish} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 6, marginTop: 6, paddingTop: 8, borderTopWidth: 1, borderTopColor: Burgundy.glassBorder },
  row: { flexDirection: 'row', gap: 8 },
  title: { fontFamily: Fonts.sansBold, fontSize: 12, color: Burgundy.goldLight },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted },
  warn: { fontFamily: Fonts.sans, fontSize: 12, color: '#F59E0B' },
  input: { minHeight: 40, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.md, backgroundColor: Burgundy.glassInput, paddingHorizontal: 10, fontFamily: Fonts.sans, fontSize: 13, color: Burgundy.cream },
});
