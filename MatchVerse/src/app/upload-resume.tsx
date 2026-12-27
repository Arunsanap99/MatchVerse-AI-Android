import {FeatureGate} from '@/providers/ConfigProvider';
import { assertDocument, assertResume, UNREADABLE } from '@/lib/resumeValidation';
import { deviceMatches, invalidateJobCache } from '@/lib/deviceMatches';
import { Promotion } from '@/components/mv/Promotion';
import { Text } from '@/components/mv/Typography';
import { ui, Tags } from '@/components/mv/Guide';
import { extractResumeProfileFromText } from '@/lib/matchingEngine';
import { apiClient, API_BASE_URL } from '@/lib/api/client';
import { File as LocalFile } from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import { router } from 'expo-router';
import { CloudUpload, FileText, Trash2 } from 'lucide-react-native';
import React, { useCallback, useEffect, useState } from 'react';
import {
  NativeModules,
  Linking,
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { PrimaryButton, StatusPill, StickyFooter } from '@/components/mv/Primitives';
import { COLORS } from '@/constants/mockData';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import { useAuth } from '@/providers/AuthProvider';

interface ResumeRecord {
  id: string;
  file_name: string;
  storage_path: string;
  mime_type: string | null;
  size_bytes: number | null;
  created_at: string;
}

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
];

export default function GuardedScreen(){return <FeatureGate name="resume"><UploadResumeScreen /></FeatureGate>}
function UploadResumeScreen() {
  const { user } = useAuth();
  const [summary, setSummary] = useState<{
    skills: string[];
    experienceYears: number;
    provider?: string;
    education?: string[];
    projects?: string[];
  }>();
  const [resumes, setResumes] = useState<ResumeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [ai, allowAI] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadResumes = useCallback(async () => {
    if (!user || !isSupabaseConfigured) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { data, error: qErr } = await getSupabaseClient()
        .from('resumes')
        .select('id, file_name, storage_path, mime_type, size_bytes, created_at, parsed_data')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });
      if (qErr) throw new Error(qErr.message);
      setSummary(data?.[0]?.parsed_data?.validated && data[0].parsed_data.analyzed ? data[0].parsed_data : undefined);
      setResumes((data ?? []) as ResumeRecord[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load resumes.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    const initial = setTimeout(() => void loadResumes(), 0);
    return () => clearTimeout(initial);
  }, [loadResumes]);

  const handlePickAndUpload = async () => {
    if (!user) {
      Alert.alert('Sign In Required', 'Please sign in before uploading a resume.');
      return;
    }
    setError(null);
    const result = await DocumentPicker.getDocumentAsync({
      type: ALLOWED_TYPES,
      copyToCacheDirectory: true,
    });
    if (result.canceled || !result.assets?.[0]) return;

    const asset = result.assets[0];
    if (asset.size && asset.size > MAX_BYTES) {
      setError('File exceeds the 5 MB limit.');
      return;
    }

    setUploading(true);
    try {
      const response = await fetch(asset.uri);
      const blob = await response.arrayBuffer();
      if (blob.byteLength > 5242880) throw Error('File exceeds 5 MB');
      const safeName = (asset.name || 'resume.pdf').replace(/[^A-Za-z0-9._-]/g, '_');
      const mimeType = safeName.toLowerCase().endsWith('.txt')
        ? 'text/plain'
        : safeName.toLowerCase().endsWith('.docx')
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'application/pdf';
      assertDocument(new Uint8Array(blob), safeName);
      const file = new LocalFile(asset.uri);
      let analysis: ReturnType<typeof extractResumeProfileFromText> | undefined;
      let provider = 'device';
      if (API_BASE_URL) {
        try {
          const r = await apiClient.post(
            '/api/v1/candidate/resume/validate',
            { ai, base64Content: await file.base64(), fileName: safeName, mimeType },
            { timeout: 45000 },
          );
          if (r.data?.valid === true && Array.isArray(r.data.extracted?.skills)) {
            analysis = r.data.extracted;
            provider = r.data.skillProvider;
          }
        } catch (err) {
          if (err instanceof Error && err.message.startsWith('This document does not appear')) throw err;
        }
      }
      if (!analysis) {
        let text: string;
        try {
          text =
            mimeType === 'text/plain'
              ? await file.text()
              : await NativeModules.MatchTools.extract(asset.uri, safeName.toLowerCase().endsWith('.docx'));
        } catch {
          throw Error(UNREADABLE);
        }
        assertResume(text);
        analysis = extractResumeProfileFromText(text);
      }
      if (!analysis.skills.length)
        throw Error(
          'No skills recognized. Add a clear skills section and try again. Your previous resume is unchanged.',
        );
      const storagePath = user.id + '/' + Date.now() + '-' + safeName;
      const supabase = getSupabaseClient();
      const { error: upErr } = await supabase.storage
        .from('resumes')
        .upload(storagePath, blob, { contentType: mimeType, upsert: false });
      if (upErr) throw Error('Upload failed. Check your connection and try again.');
      const { data: record, error: dbErr } = await supabase
        .from('resumes')
        .insert({
          user_id: user.id,
          file_name: asset.name || safeName,
          storage_path: storagePath,
          mime_type: mimeType,
          size_bytes: blob.byteLength,
          is_primary: true,
          parsed_data: { ...analysis, provider, analyzed: true, validated: true },
        })
        .select('id')
        .single();
      if (dbErr || !record) {
        const state = await supabase
          .from('resumes')
          .select('id')
          .eq('user_id', user.id)
          .eq('storage_path', storagePath)
          .maybeSingle();
        if (!state.data) {
          if (!state.error) await supabase.storage.from('resumes').remove([storagePath]);
          throw Error('Could not confirm resume upload. Refresh to check your active resume.');
        }
      }
      setSummary({ ...analysis, provider });
      await loadResumes();
      Alert.alert('Resume analyzed', analysis.skills.join(', '));
      invalidateJobCache();
      void deviceMatches(user.id, undefined, 0).catch(() =>
        setError('Resume saved. Open Matches to retry calculation.'),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (rec: ResumeRecord) => {
    if (!user) return;
    setError(null);
    try {
      const supabase = getSupabaseClient();
      const removed = await supabase.storage.from('resumes').remove([rec.storage_path]);
      if (removed.error) throw Error('Could not delete the stored file');
      const { error: delErr } = await supabase
        .from('resumes')
        .delete()
        .eq('id', rec.id)
        .eq('user_id', user.id);
      if (delErr) throw new Error(delErr.message);
      setSummary(undefined);
      await loadResumes();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BackHeader title="Upload Resume" right={<StatusPill label="Private" tone="green" />} />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Text style={styles.heading}>Smart Resume Upload</Text>
        <Text style={styles.sub}>Stored privately in your MatchVerse account (PDF, DOCX, or TXT)</Text>

        <View style={ui.box}>
          <Text style={ui.title}>What to include</Text>
          <Text style={ui.muted}>
            Add contact details, education, skills and projects or work experience. Freshers can use academic
            projects. Choose a clear, unlocked file under 5 MB. Marksheets and certificates are not resumes.
          </Text>
          <Pressable
            accessibilityRole="link"
            onPress={() =>
              void Linking.openURL('https://skillverse.web.app').catch(() =>
                Alert.alert('Browser unavailable'),
              )
            }
          >
            <Text style={ui.link}>Build a resume with SkillVerse AI</Text>
          </Pressable>
        </View>
        {error ? <Text style={styles.err}>{error}</Text> : null}

        <Pressable onPress={() => allowAI(!ai)}>
          <Text style={styles.sub}>
            {ai ? '[x]' : '[ ]'} Allow Gemini or Groq to analyze selected skill lines
          </Text>
        </Pressable>
        <Pressable style={styles.dropZone} onPress={() => void handlePickAndUpload()} disabled={uploading}>
          <View style={styles.cloudCircle}>
            {uploading ? (
              <ActivityIndicator color={COLORS.blue} />
            ) : (
              <CloudUpload size={26} color={COLORS.blue} />
            )}
          </View>
          <Text style={styles.dropTitle}>
            {uploading ? 'Uploading...' : 'Tap to upload PDF, DOCX, or TXT'}
          </Text>
          <Text style={styles.dropSub}>Up to 5 MB. On-device PDF scanning supports up to 12 pages.</Text>
        </Pressable>

        {loading ? (
          <ActivityIndicator color={COLORS.blue} style={{ marginTop: 12 }} />
        ) : resumes.length === 0 ? (
          <Text style={styles.sub}>No resumes uploaded yet.</Text>
        ) : (
          resumes.map((rec) => (
            <View key={rec.id} style={styles.fileCard}>
              <View style={styles.pdfIcon}>
                <FileText size={20} color={COLORS.blue} />
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  onPress={() => router.push(('/document/' + rec.id) as import('expo-router').Href)}
                  style={styles.fileName}
                  numberOfLines={1}
                >
                  {rec.file_name}
                </Text>
                <Text style={styles.fileMeta}>
                  {rec.size_bytes ? `${Math.round(rec.size_bytes / 1024)} KB • ` : ''}
                  {new Date(rec.created_at).toLocaleDateString()}
                </Text>
              </View>
              <Pressable
                disabled={uploading}
                onPress={() =>
                  Alert.alert('Delete resume?', 'The file and associated matches will be removed.', [
                    { text: 'Cancel' },
                    { text: 'Delete', style: 'destructive', onPress: () => void handleDelete(rec) },
                  ])
                }
                hitSlop={8}
              >
                <Trash2 size={18} color={COLORS.redText} />
              </Pressable>
            </View>
          ))
        )}
        {summary && (
          <View style={ui.box}>
            <Text style={ui.title}>Resume summary</Text>
            <Text>
              {summary.provider === 'gemini'
                ? 'Skills analyzed with Gemini'
                : summary.provider === 'groq'
                  ? 'Skills analyzed with Groq'
                  : 'Skills detected using built-in rules'}
            </Text>
            <View style={ui.row}>
              {[
                [summary.skills.length, 'Skills'],
                [summary.experienceYears || 0, 'Years experience'],
              ].map(([v, k]) => (
                <View
                  key={k}
                  style={{
                    flex: 1,
                    padding: 13,
                    backgroundColor: COLORS.slate,
                    borderRadius: 8,
                    alignItems: 'center',
                  }}
                >
                  <Text style={ui.heading}>{v}</Text>
                  <Text style={ui.muted}>{k}</Text>
                </View>
              ))}
            </View>
            <Text style={ui.title}>Extracted Skills</Text>
            <Tags green items={summary.skills} />
            {!!summary.education?.length && (
              <>
                <Text style={ui.title}>Education</Text>
                <Text style={ui.muted}>{summary.education.join('\n')}</Text>
              </>
            )}
            {!!summary.projects?.length && (
              <>
                <Text style={ui.title}>Projects</Text>
                <Text style={ui.muted}>{summary.projects.join('\n')}</Text>
              </>
            )}
            <Pressable onPress={() => router.push('/skills')}>
              <Text style={ui.link}>Review skills</Text>
            </Pressable>
          </View>
        )}
        <Promotion slot="resume" />
      </ScrollView>
      <StickyFooter>
        <PrimaryButton title="Continue to Preferences" onPress={() => router.push('/preferences')} />
      </StickyFooter>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.white },
  scroll: { padding: 18, paddingBottom: 24, gap: 14 },
  heading: { fontSize: 20, fontWeight: '700', color: COLORS.navy },
  sub: { fontSize: 12.5, color: COLORS.slateText },
  err: { fontSize: 12.5, color: COLORS.redText },
  dropZone: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: COLORS.blueBorder,
    backgroundColor: COLORS.blueSoft,
    borderRadius: 16,
    paddingVertical: 28,
    alignItems: 'center',
    gap: 6,
  },
  cloudCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: COLORS.white,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  dropTitle: { fontSize: 14, fontWeight: '700', color: COLORS.navy },
  dropSub: { fontSize: 12, color: COLORS.slateText },
  fileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    borderRadius: 10,
    elevation: 1,
    shadowColor: '#0F172A',
    shadowOpacity: 0.045,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    padding: 14,
    backgroundColor: COLORS.canvas,
  },
  pdfIcon: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileName: { fontSize: 13.5, fontWeight: '700', color: COLORS.navy },
  fileMeta: { fontSize: 11.5, color: COLORS.slateText, marginTop: 2 },
});
