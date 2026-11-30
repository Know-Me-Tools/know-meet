import type {
  LocalTranscriptEntry,
  LocalTranscriptLine,
  TranscriptionRequest,
  TranscriptOccurrence,
} from "@know-meet/domain";

export type {
  LocalTranscriptEntry,
  LocalTranscriptLine,
  TranscriptOccurrence,
} from "@know-meet/domain";

export type LocalTranscriptState =
  | "off"
  | "checking-device"
  | "preparing"
  | "ready"
  | "checking-peers"
  | "waiting-for-consent"
  | "waiting-for-audio"
  | "capturing"
  | "paused"
  | "unavailable";

export interface LocalTranscriptPeer {
  readonly key: string;
  readonly displayName: string;
  readonly fromSessionId: string;
  readonly requestId: string;
  readonly roomEpoch: string;
  readonly revision: number;
  readonly retention: TranscriptionRequest["retention"];
  readonly state: "pending" | "allowed" | "running" | "withdrawing";
}

export interface LocalTranscriptView {
  readonly state: LocalTranscriptState;
  readonly peers: readonly LocalTranscriptPeer[];
  readonly roomReady: boolean;
  readonly roomSupportsConsent: boolean;
  readonly localCaptureSupported: boolean;
  readonly lines: readonly LocalTranscriptLine[];
  readonly captionStartId: number;
  readonly provisionalLines: readonly LocalTranscriptLine[];
  readonly downloadedBytes: number;
  readonly consentProgress: readonly { readonly displayName: string; readonly agreed: boolean }[];
  readonly withdrawalAcknowledged: string | null;
  readonly omittedLines: boolean;
  readonly canKeep: boolean;
  readonly saveStatus: "unsaved" | "saving" | "saved" | "changed" | "unconfirmed";
}

export interface LocalTranscriptServices {
  readonly downloadBytes: number;
  readonly getSnapshot: () => LocalTranscriptView;
  readonly subscribe: (change: () => void) => () => void;
  readonly prepare: () => Promise<boolean>;
  readonly cancelPrepare: () => void;
  readonly request: (retention: TranscriptionRequest["retention"]) => Promise<boolean>;
  readonly answer: (key: string, response: "allow" | "decline" | "withdraw") => Promise<boolean>;
  readonly pause: () => void;
  readonly cancelRequest: () => void;
  readonly resume: () => Promise<boolean>;
  readonly canOfferRetention: () => boolean;
  readonly searchOccurrences: (query: string) => Promise<readonly TranscriptOccurrence[]>;
  readonly searchLive: (query: string) => Promise<readonly number[]>;
  readonly includedInSave: (lineId: number) => boolean | null;
  readonly selectForSave: (lineId: number, included: boolean) => void;
  readonly save: () => Promise<void>;
  readonly saved: {
    readonly list: () => Promise<readonly LocalTranscriptEntry[]>;
    readonly open: (id: string) => Promise<readonly LocalTranscriptLine[]>;
    readonly search: (id: string, query: string) => Promise<readonly number[]>;
    readonly remove: (id: string) => Promise<void>;
  };
}
