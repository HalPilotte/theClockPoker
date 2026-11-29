import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
const PROCESS_SET_QUOTA = 0x0100;
const PROCESS_TERMINATE = 0x0001;
/** Size of JOBOBJECT_EXTENDED_LIMIT_INFORMATION on 64-bit Windows. */
const EXTENDED_LIMIT_BYTES = 144;
const LIMIT_FLAGS_OFFSET = 16;

export type WindowsJob = {
  assign(pid: number): boolean;
  close(): void;
};

type Kernel = {
  func(definition: string): (...args: unknown[]) => unknown;
};

/**
 * Creates a Job Object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE.
 * Returns null when this is not Windows or the object cannot be created.
 * Execution of this path is UNVERIFIED until it runs on windows-latest.
 */
export function createWindowsJob(): WindowsJob | null {
  if (process.platform !== 'win32') return null;
  try {
    const koffi = require('koffi') as { load(file: string): Kernel };
    const kernel32 = koffi.load('kernel32.dll');
    const CreateJobObjectW = kernel32.func('void* __stdcall CreateJobObjectW(void *lpJobAttributes, void *lpName)');
    const SetInformationJobObject = kernel32.func(
      'int __stdcall SetInformationJobObject(void *hJob, int JobObjectInfoClass, uint8_t *lpJobObjectInfo, uint32 cbJobObjectInfoLength)',
    );
    const OpenProcess = kernel32.func(
      'void* __stdcall OpenProcess(uint32 dwDesiredAccess, int bInheritHandle, uint32 dwProcessId)',
    );
    const AssignProcessToJobObject = kernel32.func('int __stdcall AssignProcessToJobObject(void *hJob, void *hProcess)');
    const CloseHandle = kernel32.func('int __stdcall CloseHandle(void *hObject)');
    const job = CreateJobObjectW(null, null);
    if (!job) return null;
    const info = Buffer.alloc(EXTENDED_LIMIT_BYTES);
    info.writeUInt32LE(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, LIMIT_FLAGS_OFFSET);
    if (!SetInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, info, info.length)) {
      CloseHandle(job);
      return null;
    }
    let open = true;
    return {
      assign(pid: number): boolean {
        if (!open || !Number.isInteger(pid) || pid <= 0) return false;
        const handle = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        if (!handle) return false;
        const assigned = Boolean(AssignProcessToJobObject(job, handle));
        CloseHandle(handle);
        return assigned;
      },
      close(): void {
        if (!open) return;
        open = false;
        CloseHandle(job);
      },
    };
  } catch {
    return null;
  }
}
