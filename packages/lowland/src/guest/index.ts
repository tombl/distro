/**
 * Commands, files and mounts in a machine, over its {@link guestAgent}.
 *
 * @module
 */

export { MountFlags, ProtocolError, SystemError, UnmountFlags } from "./abi.ts";
export {
  type ConnectOptions,
  type Guest,
  guestAgent,
  type GuestAgent,
  type PowerOptions,
  type RunResult,
} from "./agent.ts";
export {
  type Exec,
  type ExecOptions,
  type FileData,
  type FileSystem,
  type Mount,
  type MountOptions,
  type Unmount,
} from "./client.ts";
export {
  type DirEntry,
  type FileInfo,
  FsFile,
  type MkdirOptions,
  type OpenOptions,
  SeekMode,
  type WriteFileOptions,
} from "./file.ts";
export { ChildProcess, type CommandStatus, type Signal } from "./process.ts";
