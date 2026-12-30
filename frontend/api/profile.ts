import { invoke } from "@tauri-apps/api/core";

export type ProfileProviderMetadata = {
  providerId?: string;
  providerName?: string;
  providerType?: string;
  modelId?: string;
  modelName?: string;
};

export type ProfilePreview = {
  formatVersion: number;
  agentName: string;
  soulVersion: number;
  createdAt: number;
  memoryCount: number;
  relationshipAvailable: boolean;
  relationshipMemoryCount: number;
  activePetPackId: string;
  provider: ProfileProviderMetadata;
};

export type ProfileExportResult = {
  path: string;
  preview: ProfilePreview;
};

export type ProfileImportResult = {
  backupPath: string;
  preview: ProfilePreview;
};

export function exportCompanionProfile() {
  return invoke<ProfileExportResult>("export_companion_profile");
}

export function readCompanionProfileFile(file: File) {
  return file.text();
}

/** Parses and validates locally selected JSON without changing current state. */
export function previewCompanionProfile(profileJson: string) {
  return invoke<ProfilePreview>("preview_companion_profile", { profileJson });
}

/**
 * Replaces the portable profile after explicit confirmation. The service creates a
 * readable backup before applying the import in a SQLite transaction.
 */
export function importCompanionProfile(
  profileJson: string,
  confirmReplace: boolean,
) {
  return invoke<ProfileImportResult>("import_companion_profile", {
    profileJson,
    confirmReplace,
  });
}
