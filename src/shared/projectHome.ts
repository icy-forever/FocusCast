import type { ProjectOpenResult } from './project';

export interface HomeProject {
  readonly id: string;
  readonly name: string;
  readonly modifiedAt: number;
  readonly duration: number;
}
export interface InterruptedRecording {
  readonly id: string;
  readonly name: string;
  readonly modifiedAt: number;
  readonly segments: number;
}
export interface ProjectHomeState {
  readonly recent: readonly HomeProject[];
  readonly recover: readonly InterruptedRecording[];
}
export type RecoverResult = { readonly ok: true; readonly opened: ProjectOpenResult; readonly markerNotice?: string }
  | { readonly ok: false; readonly message: string };
