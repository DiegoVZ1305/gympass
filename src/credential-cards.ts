import { api } from './api';
import { inlineLogo } from './card-download';
import { kindLabels, type Settings } from '../lib/domain';
import { displayBrandColor } from '../lib/branding';
import type { CardData } from '../lib/card';

export type CredentialSettings = Pick<
  Settings,
  'name' | 'brand_color' | 'logo_path' | 'credential_color' | 'credential_watermark_size' | 'credential_background' | 'credential_orientation'
>;

export async function credentialCardData(
  id: string,
  settings: CredentialSettings,
  signal?: AbortSignal,
): Promise<CardData> {
  const row = await api<{
    name: string;
    document: string;
    department: string;
    person_kind: string;
    expires: string | null;
    membership_managed?: number;
    sessions_remaining?: number;
    person_id: string;
    photo_path: string | null;
    code: string;
    plan_name?: string;
  }>('credentials/' + encodeURIComponent(id) + '/card', 'GET', undefined, signal);
  return {
    name: row.name,
    document: row.document,
    subtitle: row.department || kindLabels[row.person_kind],
    organization: settings.name,
    expires: null,
    access_note: 'Acceso según el plan vigente',
    plan_name: row.plan_name || 'Sin plan vigente',
    code: row.code,
    accent: settings.credential_color || displayBrandColor(settings.brand_color),
    header: settings.credential_color,
    watermark_size: settings.credential_watermark_size,
    background_color: settings.credential_background,
    orientation: settings.credential_orientation,
    watermark: settings.logo_path ? await inlineLogo(settings.logo_path) : null,
    label: 'Credencial permanente',
  };
}
