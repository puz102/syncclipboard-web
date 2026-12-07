/** 与 SyncClipboard.Shared.Profiles.ProfileType 一一对应。 */
export const ProfileType = { Text: 0, File: 1, Image: 2, Group: 3 } as const;
export type ProfileTypeValue = (typeof ProfileType)[keyof typeof ProfileType];

export const TYPE_NAMES = ['Text', 'File', 'Image', 'Group'] as const;
export type TypeName = (typeof TYPE_NAMES)[number];

/** 与服务端 ProfileTypeFilter 位标志一致。 */
export const TypeFilter = { Text: 1, File: 2, Image: 4, Group: 8, All: 15 } as const;

/** TextProfile 的附件阈值：超过该长度的文本，正文改走附件通道。 */
export const TEXT_TRANSFER_THRESHOLD = 10240;

export interface Profile {
  type: ProfileTypeValue;
  hash: string;
  text: string;
  hasData: boolean;
  dataName: string | null;
  transferDataHash: string | null;
  size: number | null;
  syncedAt: string | null;
}

export interface HistoryRecord {
  hash: string;
  type: ProfileTypeValue;
  text: string;
  title: string | null;
  tags: string[] | null;
  createTime: string;
  lastModified: string;
  lastAccessed: string;
  starred: boolean;
  pinned: boolean;
  size: number;
  hasData: boolean;
  version: number;
  isDeleted: boolean;
}

export interface HistoryQuery {
  page?: number;
  types?: number;
  searchText?: string;
  searchTitles?: boolean;
  starred?: boolean | null;
  onlyUntagged?: boolean;
  tags?: string[] | null;
  sortByLastAccessed?: boolean;
  before?: string | null;
  after?: string | null;
  modifiedAfter?: string | null;
}

export interface ServerCapabilities {
  historySync?: boolean;
  historyTags?: boolean;
  historyTitle?: boolean;
}

export interface ServerInfo {
  version: string | null;
  capabilities: ServerCapabilities | null;
}

export type SessionMode = 'direct' | 'session';

export interface SessionInfo {
  mode: SessionMode;
  user?: string | null;
  upstream?: string | null;
  /** 会话里是否已经封了服务端凭据（决定设置页显示「已配置」还是「未配置」） */
  hasUpstreamCreds?: boolean;
}

export interface Credentials {
  baseUrl: string;
  user: string;
  pass: string;
}

export type HistoryPatch = {
  tags?: string[];
  title?: string;
  starred?: boolean;
  pinned?: boolean;
  isDelete?: boolean;
  version?: number;
};
