// Windows x64 owned process lifecycle. Bounded stream protocol version 2.
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
class JobHost
{
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits
    {
        public long perProcess;
        public long perJob;
        public uint flags;
        public UIntPtr minWs;
        public UIntPtr maxWs;
        public uint activeLimit;
        public UIntPtr affinity;
        public uint priority;
        public uint scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct IoCounters
    {
        public ulong readOperations;
        public ulong writeOperations;
        public ulong otherOperations;
        public ulong readBytes;
        public ulong writeBytes;
        public ulong otherBytes;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits
    {
        public BasicLimits basic;
        public IoCounters io;
        public UIntPtr processMemory;
        public UIntPtr jobMemory;
        public UIntPtr peakProcess;
        public UIntPtr peakJob;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo
    {
        public int cb;
        public string reserved;
        public string desktop;
        public string title;
        public uint x;
        public uint y;
        public uint xSize;
        public uint ySize;
        public uint xChars;
        public uint yChars;
        public uint fill;
        public uint flags;
        public ushort showWindow;
        public ushort reserved2;
        public IntPtr reservedPtr;
        public IntPtr input;
        public IntPtr output;
        public IntPtr error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfoEx
    {
        public StartupInfo info;
        public IntPtr attributes;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo
    {
        public IntPtr process;
        public IntPtr thread;
        public uint pid;
        public uint tid;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Accounting
    {
        public long user;
        public long kernel;
        public long periodUser;
        public long periodKernel;
        public uint faults;
        public uint total;
        public uint active;
        public uint terminated;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr sa, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting info, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size,
        IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")]
    static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr psa, IntPtr tsa, bool inherit, uint flags,
        IntPtr env, string cwd, ref StartupInfoEx startup, out ProcessInfo processInfo);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);
    static void Check(bool success, string operation)
    {
        if (!success) throw new Exception(operation + ":" + Marshal.GetLastWin32Error());
    }
    // Windows CRT argument quoting; CreateProcess receives an explicit executable.
    static string Quote(string value)
    {
        StringBuilder s = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value)
        {
            if (c == '\\')
            {
                slashes ++;
                continue;
            }
            if (c == '\"') s.Append('\\', slashes * 2 + 1);
            else s.Append('\\', slashes);
            s.Append(c);
            slashes = 0;
        }
        return s.Append('\\', slashes * 2).Append('"').ToString();
    }
    static uint Active(IntPtr job)
    {
        Accounting a;
        Check(QueryInformationJobObject(job, 1, out a,(uint) Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero),
            "query-job");
        return a.active;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct SecurityAttributes
    {
        public int length;
        public IntPtr descriptor;
        [MarshalAs(UnmanagedType.Bool)]
        public bool inherit;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFile(string name, uint access, uint share, ref SecurityAttributes security,
        uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetHandleInformation(IntPtr handle, out uint flags);
    static string ControlLine()
    {
        StringBuilder line = new StringBuilder();
        for (int i = 0;  i < 16;  i ++)
        {
            int c = Console.Read();
            if (c < 0) return null;
            if (c == 10) return line.ToString().TrimEnd('\r');
            line.Append((char) c);
        }
        throw new Exception("Control frame too large");
    }
    static void NoLinks(string value)
    {
        string p = Path.GetFullPath(value);
        while (p != null)
        {
            if ((File.GetAttributes(p) & FileAttributes.ReparsePoint) != 0) throw new Exception("Reparse path denied");
            p = Path.GetDirectoryName(p);
        }
    }
    [StructLayout(LayoutKind.Sequential)]
    struct CompletionInfo
    {
        public IntPtr key, port;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CreatePipe(out IntPtr read, out IntPtr write, ref SecurityAttributes security, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateIoCompletionPort(IntPtr file, IntPtr existing, UIntPtr key, uint threads);
    [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "SetInformationJobObject")]
    static extern bool AssociateJob(IntPtr job, int kind, ref CompletionInfo info, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetQueuedCompletionStatus(IntPtr port, out uint message, out UIntPtr key, out IntPtr overlap,
        uint timeout);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "QueryInformationJobObject")]
    static extern bool QueryLimits(IntPtr job, int kind, out ExtendedLimits info, uint size, IntPtr returned);
    static readonly object OutputLock = new object();
    static volatile bool StreamFailure;
    static void Frame(string value)
    {
        lock (OutputLock)
        {
            Console.WriteLine(value);
            Console.Out.Flush();
        }
    }
    static void Drain(IntPtr handle, string channel, IntPtr job)
    {
        try
        {
            using (FileStream stream = new FileStream(new SafeFileHandle(handle, true), FileAccess.Read, 4096,
                false))
            {
                byte[] buffer = new byte[4096];
                int count;
                while ((count = stream.Read(buffer, 0, buffer.Length)) > 0) Frame("stream:" + channel + ":" + Convert.ToBase64String(buffer,
                    0, count));
            }
        }
        catch
        {
            StreamFailure = true;
            TerminateJobObject(job, 126);
        }
    }
    [StructLayout(LayoutKind.Sequential)]
    struct FileIdentity
    {
        public uint attributes;
        public uint creationLow;
        public uint creationHigh;
        public uint accessLow;
        public uint accessHigh;
        public uint writeLow;
        public uint writeHigh;
        public uint volume;
        public uint sizeHigh;
        public uint sizeLow;
        public uint links;
        public uint indexHigh;
        public uint indexLow;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(IntPtr handle, out FileIdentity identity);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetFinalPathNameByHandle(IntPtr handle, StringBuilder name, uint size, uint flags);
    static void VerifyPathHandle(IntPtr handle, string expected, bool file)
    {
        FileIdentity identity;
        Check(GetFileInformationByHandle(handle, out identity), "path-identity");
        Check((identity.attributes & 0x400) == 0 &&(file ?((identity.attributes & 0x10) == 0 && identity.links == 1) :((identity.attributes
            & 0x10) != 0)), "path-type-or-link");
        StringBuilder name = new StringBuilder(32768);
        uint length = GetFinalPathNameByHandle(handle, name,(uint) name.Capacity, 0);
        Check(length > 0 && length < name.Capacity, "resolved-path");
        string resolved = name.ToString();
        if (resolved.StartsWith(@"\\?\")) resolved = resolved.Substring(4);
        Check(String.Equals(resolved.TrimEnd('\\'), Path.GetFullPath(expected).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase),
            "path-resolution-mismatch");
        Check(SetHandleInformation(handle, 1, 0), "path-pin-noninherit");
    }
    static void PinDirectory(string value, string root, System.Collections.Generic.Dictionary<string, IntPtr> pins)
    {
        string full = Path.GetFullPath(value);
        if (pins.ContainsKey(full)) return;
        if (!String.Equals(full, root, StringComparison.OrdinalIgnoreCase) && !full.StartsWith(root + Path.DirectorySeparatorChar,
            StringComparison.OrdinalIgnoreCase)) throw new Exception("Private directory pin required");
        if (!String.Equals(full, root, StringComparison.OrdinalIgnoreCase)) PinDirectory(Path.GetDirectoryName(full),
            root, pins);
        SecurityAttributes security = new SecurityAttributes();
        security.length = Marshal.SizeOf(typeof(SecurityAttributes));
        security.inherit = false;
        IntPtr handle = CreateFile(full, 0x80, 1, ref security, 3, 0x02200000, IntPtr.Zero);
        Check(handle != new IntPtr(- 1), "pin-directory");
        try
        {
            VerifyPathHandle(handle, full, false);
            pins.Add(full, handle);
        }
        catch
        {
            CloseHandle(handle);
            throw;
        }
    }
    static FileStream PinFile(string file)
    {
        FileStream stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            VerifyPathHandle(stream.SafeFileHandle.DangerousGetHandle(), file, true);
            return stream;
        }
        catch
        {
            stream.Dispose();
            throw;
        }
    }
    static string StreamDigest(FileStream stream)
    {
        string digest;
        using (var hash = System.Security.Cryptography.SHA256.Create())
            digest = BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        stream.Position = 0;
        return digest;
    }
    static void PinFormatInputs(string[] args, string privateRoot,
        System.Collections.Generic.Dictionary<string, IntPtr> directories,
        System.Collections.Generic.List<FileStream> files)
    {
        if (args.Length != 7 || args[6].Length != 64) throw new Exception("Format manifest required");
        string repository = Path.GetFullPath(args[4]);
        string backend = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            @"Desktop\renyqo-folder\renyqo-app");
        string temporary = Path.Combine(privateRoot, "tmp") + Path.DirectorySeparatorChar;
        bool fixture = repository.StartsWith(temporary, StringComparison.OrdinalIgnoreCase) &&
            Path.GetFileName(repository).StartsWith("be-format-repository-", StringComparison.Ordinal);
        if (!String.Equals(repository, backend, StringComparison.OrdinalIgnoreCase) && !fixture)
            throw new Exception("Backend repository denied");
        string cli = Path.Combine(repository, @"node_modules\prettier\bin\prettier.cjs");
        if (!String.Equals(Path.GetFullPath(args[1]), cli, StringComparison.OrdinalIgnoreCase))
            throw new Exception("Backend formatter denied");
        if (!Path.GetFullPath(args[5]).StartsWith(Path.GetFullPath(args[2]) + Path.DirectorySeparatorChar,
            StringComparison.OrdinalIgnoreCase)) throw new Exception("Private format manifest denied");
        NoLinks(repository);
        NoLinks(args[5]);
        PinDirectory(repository, repository, directories);
        FileStream manifest = PinFile(args[5]);
        files.Add(manifest);
        if (manifest.Length > 1048576 || StreamDigest(manifest) != args[6])
            throw new Exception("Format manifest integrity mismatch");
        string text;
        using (var reader = new StreamReader(manifest, Encoding.UTF8, true, 4096, true))
            text = reader.ReadToEnd();
        string[] lines = text.TrimEnd('\n').Split('\n');
        if (lines.Length < 6 || lines.Length > 513 || lines[0] != "backend-format-v1")
            throw new Exception("Format manifest contract mismatch");
        var seen = new System.Collections.Generic.Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
        for (int i = 1; i < lines.Length; i++)
        {
            string[] fields = lines[i].Split('\t');
            if (fields.Length != 2 || fields[1].Length != 64) throw new Exception("Format input contract mismatch");
            string file = Encoding.UTF8.GetString(Convert.FromBase64String(fields[0]));
            string full = Path.GetFullPath(file);
            bool node = String.Equals(full, Path.GetFullPath(args[0]), StringComparison.OrdinalIgnoreCase);
            if ((!node && !full.StartsWith(repository + Path.DirectorySeparatorChar,
                StringComparison.OrdinalIgnoreCase)) || seen.ContainsKey(full)) throw new Exception("Format input denied");
            seen.Add(full, true);
            NoLinks(full);
            PinDirectory(Path.GetDirectoryName(full), node ? privateRoot : repository, directories);
            FileStream input = PinFile(full);
            files.Add(input);
            if (StreamDigest(input) != fields[1]) throw new Exception("Format input drift");
        }
        foreach (string required in new string[] { args[0], cli, Path.Combine(repository, @"src\main.ts"),
            Path.Combine(repository, ".prettierrc"), Path.Combine(repository, "package-lock.json"),
            Path.Combine(repository, "package.json"), Path.Combine(repository, ".nvmrc") })
            if (!seen.ContainsKey(Path.GetFullPath(required))) throw new Exception("Missing format input pin");
    }
    static int Main(string[] args)
    {
        IntPtr job = IntPtr.Zero;
        IntPtr attributesBuffer = IntPtr.Zero;
        IntPtr jobValue = IntPtr.Zero;
        IntPtr nul = IntPtr.Zero;
        IntPtr handles = IntPtr.Zero;
        IntPtr environment = IntPtr.Zero;
        ProcessInfo processInfo = new ProcessInfo();
        bool attributesInitialized = false;
        IntPtr outputRead = IntPtr.Zero;
        IntPtr outputWrite = IntPtr.Zero;
        IntPtr errorRead = IntPtr.Zero;
        IntPtr errorWrite = IntPtr.Zero;
        IntPtr port = IntPtr.Zero;
        IntPtr inputRead = IntPtr.Zero;
        IntPtr inputWrite = IntPtr.Zero;
        Timer deadline = null;
        Timer escalation = null;
        FileStream pinnedNode = null, pinnedFixture = null;
        var formatPins = new System.Collections.Generic.List<FileStream>();
        var pins = new System.Collections.Generic.Dictionary<string, IntPtr>(StringComparer.OrdinalIgnoreCase);
        try
        {
            if (args.Length == 1 && args[0] == "--version")
            {
                Console.WriteLine("protocol=2;clr=" + Environment.Version + ";framework=" + System.Diagnostics.FileVersionInfo.
                    GetVersionInfo(typeof(object).Assembly.Location).FileVersion);
                return 0;
            }
            if (args.Length == 2 && args[0] == "--lease")
            {
                string privateRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "RenyqoStudio");
                string leasePath = Path.GetFullPath(args[1]);
                if (Path.GetFileName(leasePath) != "runtime.lease" ||(!leasePath.StartsWith(Path.Combine(privateRoot,
                    "state") + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) && !leasePath.StartsWith(Path.Combine(
                    privateRoot, "tmp") + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))) throw new Exception(
                    "Private lease path required");
                PinDirectory(Path.GetDirectoryName(leasePath), privateRoot, pins);
                NoLinks(Path.GetDirectoryName(leasePath));
                if (File.Exists(leasePath)) NoLinks(leasePath);
                using (FileStream lease = new FileStream(leasePath, FileMode.OpenOrCreate, FileAccess.ReadWrite,
                    FileShare.None))
                {
                    VerifyPathHandle(lease.SafeFileHandle.DangerousGetHandle(), leasePath, true);
                    Frame("lease:ready");
                    if (ControlLine() != null) throw new Exception("Lease accepts EOF only");
                }
                return 0;
            }
            if (args.Length < 4 || args.Length > 32) throw new Exception("Expected node, private fixture, directory, mode");
            bool format = args[3] == "format";
            bool streamed = format || args[3] == "stream";
            int total = 0;
            foreach (string arg in args)
            {
                total += arg.Length;
                if (arg.Length > 4096 || arg.IndexOf('\0') >= 0) throw new Exception("Argument limit");
            }
            if (total > 16000) throw new Exception("Command limit");
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "RenyqoStudio");
            string expected = Path.Combine(root, @"tools\node\22.24.0\node.exe");
            if (!String.Equals(Path.GetFullPath(args[0]), expected, StringComparison.OrdinalIgnoreCase)) throw new Exception(
                "Runtime denied");
            string tmp = Path.Combine(root, "tmp") + Path.DirectorySeparatorChar;
            if (!format && (!Path.GetFullPath(args[1]).StartsWith(tmp, StringComparison.OrdinalIgnoreCase) || !Path.GetFullPath(args[2]).StartsWith(
                tmp, StringComparison.OrdinalIgnoreCase) || Path.GetExtension(args[1]) != ".cjs")) throw new Exception(
                "Private fixture required");
            if (!Path.GetFullPath(args[2]).StartsWith(tmp, StringComparison.OrdinalIgnoreCase))
                throw new Exception("Private attempt directory required");
            NoLinks(args[0]);
            NoLinks(args[1]);
            NoLinks(args[2]);
            PinDirectory(Path.GetDirectoryName(args[0]), root, pins);
            if (!format) PinDirectory(Path.GetDirectoryName(args[1]), root, pins);
            PinDirectory(args[2], root, pins);
            pinnedNode = PinFile(args[0]);
            pinnedFixture = PinFile(args[1]);
            if (format) PinFormatInputs(args, root, pins, formatPins);
            if (args[3] == "stream")
            {
                if (args.Length != 6 || args[5].Length != 64) throw new Exception("Fixture digest required");
                string digest;
                using (var hash = System.Security.Cryptography.SHA256.Create())
                {
                    digest = BitConverter.ToString(hash.ComputeHash(pinnedFixture)).Replace("-", "").ToLowerInvariant();
                }
                pinnedFixture.Position = 0;
                if (!String.Equals(digest, args[5], StringComparison.Ordinal)) throw new Exception("Fixture digest mismatch");
            }
            if (args[3] != "graceful" && args[3] != "ignore" && args[3] != "stream" && !format) throw new Exception("Unsupported foundation mode");
            // The foundation fixture has a hard independent lifetime bound.
            deadline = new Timer(delegate(object state)
                {
                    Environment.Exit(124);
                }, null, format ? 160000 : args[3] == "stream" ? 45000 : 10000, Timeout.Infinite);
            job = CreateJobObject(IntPtr.Zero, null);
            Check(job != IntPtr.Zero, "create-job");
            Check(SetHandleInformation(job, 1, 0), "job-noninherit");
            uint jobFlags;
            Check(GetHandleInformation(job, out jobFlags) &&(jobFlags & 1) == 0, "verify-job-handle");
            ExtendedLimits limits = new ExtendedLimits();
            limits.basic.flags = 0x2000 | 0x8 | 0x200;
            limits.basic.activeLimit = 4;
            limits.jobMemory = new UIntPtr(512UL * 1024 * 1024);
            // KILL_ON_JOB_CLOSE; no breakaway.
            Check(SetInformationJobObject(job, 9, ref limits,(uint) Marshal.SizeOf(typeof(ExtendedLimits))),
                "job-limits");
            port = CreateIoCompletionPort(new IntPtr(- 1), IntPtr.Zero, UIntPtr.Zero, 1);
            Check(port != IntPtr.Zero, "completion-port");
            CompletionInfo completion = new CompletionInfo();
            completion.key = new IntPtr(1);
            completion.port = port;
            Check(AssociateJob(job, 7, ref completion,(uint) Marshal.SizeOf(typeof(CompletionInfo))), "job-completion-port");
            IntPtr bytes = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref bytes);
            attributesBuffer = Marshal.AllocHGlobal(bytes);
            Check(InitializeProcThreadAttributeList(attributesBuffer, 2, 0, ref bytes), "attribute-list");
            attributesInitialized = true;
            jobValue = Marshal.AllocHGlobal(IntPtr.Size);
            Marshal.WriteIntPtr(jobValue, job);
            // Atomic assignment prevents an orphan between CreateProcess and AssignProcessToJobObject.
            Check(UpdateProcThreadAttribute(attributesBuffer, 0, new IntPtr(0x2000D), jobValue, new IntPtr(IntPtr.Size),
                IntPtr.Zero, IntPtr.Zero), "job-list");
            SecurityAttributes security = new SecurityAttributes();
            security.length = Marshal.SizeOf(typeof(SecurityAttributes));
            security.inherit = true;
            nul = CreateFile("NUL", 0xC0000000, 3, ref security, 3, 0, IntPtr.Zero);
            Check(nul != new IntPtr(- 1), "open-null");
            Check(CreatePipe(out outputRead, out outputWrite, ref security, 4096), "stdout-pipe");
            Check(CreatePipe(out errorRead, out errorWrite, ref security, 4096), "stderr-pipe");
            Check(SetHandleInformation(outputRead, 1, 0) && SetHandleInformation(errorRead, 1, 0), "parent-read-noninherit");
            if (streamed)
            {
                Check(CreatePipe(out inputRead, out inputWrite, ref security, 4096), "stdin-pipe");
                Check(SetHandleInformation(inputWrite, 1, 0), "parent-input-noninherit");
            }
            handles = Marshal.AllocHGlobal(IntPtr.Size * 3);
            Marshal.WriteIntPtr(handles, 0, inputRead != IntPtr.Zero ? inputRead : nul);
            Marshal.WriteIntPtr(handles, IntPtr.Size, outputWrite);
            Marshal.WriteIntPtr(handles, IntPtr.Size * 2, errorWrite);
            Check(UpdateProcThreadAttribute(attributesBuffer, 0, new IntPtr(0x20002), handles, new IntPtr(IntPtr.Size * 3),
                IntPtr.Zero, IntPtr.Zero), "explicit-handle-list");
            string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
            string env = "SystemRoot=" + windows + "\0windir=" + windows + "\0ComSpec=" +
                Path.Combine(windows, @"System32\cmd.exe") + "\0TEMP=" + args[2] + "\0TMP=" + args[2] +
                "\0PATH=" + Path.GetDirectoryName(args[0]) + "\0NO_COLOR=1\0LANG=C\0" +
                (format ? "NODE_DISABLE_COMPILE_CACHE=1\0CACHE_DIR=" + args[2] + "\0" : "") + "\0";
            environment = Marshal.StringToHGlobalUni(env);
            StartupInfoEx si = new StartupInfoEx();
            si.info.flags = 0x100;
            si.info.input = inputRead != IntPtr.Zero ? inputRead : nul;
            si.info.output = outputWrite;
            si.info.error = errorWrite;
            si.info.cb = Marshal.SizeOf(typeof(StartupInfoEx));
            si.attributes = attributesBuffer;
            string command = Quote(args[0]);
            if (format)
                command += " " + Quote(args[1]) + " --check " + Quote("src/main.ts");
            else
                for (int i = 1; i < args.Length; i++)
                {
                    if (args[3] == "stream" && i == 5) continue;
                    command += " " + Quote(args[i]);
                }
            Check(CreateProcess(args[0], new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true, 0x08080404,
                environment, format ? args[4] : args[2], ref si, out processInfo), "create-suspended-in-job");
            if (inputRead != IntPtr.Zero)
            {
                CloseHandle(inputRead);
                inputRead = IntPtr.Zero;
            }
            CloseHandle(outputWrite);
            outputWrite = IntPtr.Zero;
            CloseHandle(errorWrite);
            errorWrite = IntPtr.Zero;
            bool member;
            Check(IsProcessInJob(processInfo.process, job, out member) && member, "membership");
            long creation;
            long exitTime;
            long kernelTime;
            long userTime;
            Check(GetProcessTimes(processInfo.process, out creation, out exitTime, out kernelTime, out userTime), "process-identity");
            Frame("assigned:pid=" + processInfo.pid + ",creation=" + creation + ",member=True,jobHandleInherited=False");
            bool cancelledBeforeResume = false;
            if (streamed)
            {
                string acknowledgment = ControlLine();
                if (acknowledgment == "cancel")
                {
                    cancelledBeforeResume = true;
                    Check(TerminateJobObject(job, 125), "cancel-suspended-job");
                }
                else if (acknowledgment != "resume") throw new Exception("Durable ownership acknowledgment required");
            }
            IntPtr outHandle = outputRead;
            IntPtr errHandle = errorRead;
            outputRead = IntPtr.Zero;
            errorRead = IntPtr.Zero;
            Thread stdout = new Thread(delegate()
                {
                    Drain(outHandle, "out", job);
                });
            stdout.IsBackground = true;
            stdout.Start();
            Thread stderr = new Thread(delegate()
                {
                    Drain(errHandle, "err", job);
                });
            stderr.IsBackground = true;
            stderr.Start();
            if (!cancelledBeforeResume)
            {
                Check(ResumeThread(processInfo.thread) != uint.MaxValue, "resume");
                Frame("ready:" + processInfo.pid);
            }
            int reason = cancelledBeforeResume ? 1 : 0, forced = cancelledBeforeResume ? 1 : 0;
            Thread controls = new Thread(delegate()
                {
                    try
                    {
                        string action = ControlLine();  if (action == "cancel")
                        {
                            Interlocked.CompareExchange(ref reason, 1, 0);  if (streamed && !format)
                            {
                                using (FileStream input = new FileStream(new SafeFileHandle(inputWrite, false),
                                FileAccess.Write, 4096, false))
                                {
                                    byte[] cancel = Encoding.ASCII.GetBytes("cancel\n");  input.Write(cancel,
                                    0, cancel.Length);  input.Flush();
                                }
                            }
                            else if (!format) File.WriteAllText(Path.Combine(args[2], "cancel"), "cancel");  escalation = new Timer(delegate(object state
                            )
                            {
                                if (Active(job) > 0)
                                {
                                    Interlocked.Exchange(ref forced, 1);  TerminateJobObject(job, 124);
                                }
                            }, null, format ? 30000 : 1500, Timeout.Infinite);
                        }
                        else
                        {
                            Interlocked.CompareExchange(ref reason, action == null ? 2 : 3, 0);  Interlocked.Exchange(ref forced,
                            1);  TerminateJobObject(job, 125);
                        }
                    }
                    catch
                    {
                        Interlocked.CompareExchange(ref reason, 3, 0);  Interlocked.Exchange(ref forced, 1);  TerminateJobObject(job,
                        126);
                    }
                });
            controls.IsBackground = true;
            if (!cancelledBeforeResume) controls.Start();
            uint processLimitHits = 0;
            while (true)
            {
                uint message;
                UIntPtr key;
                IntPtr overlap;
                Check(GetQueuedCompletionStatus(port, out message, out key, out overlap, uint.MaxValue), "job-notification");
                if (message == 3) processLimitHits ++;
                if (message == 4) break;
            }
            bool drained = stdout.Join(2000) && stderr.Join(2000);
            uint exitCode;
            Check(GetExitCodeProcess(processInfo.process, out exitCode), "exit-code");
            bool empty = Active(job) == 0;
            Accounting accounting;
            Check(QueryInformationJobObject(job, 1, out accounting,(uint) Marshal.SizeOf(typeof(Accounting)),
                IntPtr.Zero), "job-accounting");
            ExtendedLimits observed;
            Check(QueryLimits(job, 9, out observed,(uint) Marshal.SizeOf(typeof(ExtendedLimits)), IntPtr.Zero),
                "job-memory-accounting");
            Frame("finished:forced=" +(forced != 0) + ",active=" + Active(job) + ",exit=" + exitCode + ",reason=" + reason + ",streams=" +(
                drained && !StreamFailure) + ",peakJobBytes=" + observed.peakJob.ToUInt64() + ",user100ns=" + accounting.user +
                ",kernel100ns=" + accounting.kernel + ",processes=" + accounting.total + ",processLimit=" + observed.basic.activeLimit +
                ",limitTerminated=" + accounting.terminated + ",processLimitHits=" + processLimitHits);
            GC.KeepAlive(deadline);
            return empty && drained && !StreamFailure ? 0 : 2;
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e.Message);
            return 1;
        }
        finally
        {
            if (deadline != null) deadline.Dispose();
            if (escalation != null) escalation.Dispose();
            if (inputRead != IntPtr.Zero) CloseHandle(inputRead);
            if (inputWrite != IntPtr.Zero) CloseHandle(inputWrite);
            if (outputWrite != IntPtr.Zero) CloseHandle(outputWrite);
            if (errorWrite != IntPtr.Zero) CloseHandle(errorWrite);
            if (outputRead != IntPtr.Zero) CloseHandle(outputRead);
            if (errorRead != IntPtr.Zero) CloseHandle(errorRead);
            if (port != IntPtr.Zero) CloseHandle(port);
            if (processInfo.thread != IntPtr.Zero) CloseHandle(processInfo.thread);
            if (processInfo.process != IntPtr.Zero) CloseHandle(processInfo.process);
            if (job != IntPtr.Zero) CloseHandle(job);
            if (attributesBuffer != IntPtr.Zero)
            {
                if (attributesInitialized) DeleteProcThreadAttributeList(attributesBuffer);
                Marshal.FreeHGlobal(attributesBuffer);
            }
            if (jobValue != IntPtr.Zero) Marshal.FreeHGlobal(jobValue);
            if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
            if (environment != IntPtr.Zero) Marshal.FreeHGlobal(environment);
            if (nul != IntPtr.Zero && nul != new IntPtr(- 1)) CloseHandle(nul);
            if (pinnedFixture != null) pinnedFixture.Dispose();
            foreach (FileStream input in formatPins) input.Dispose();
            if (pinnedNode != null) pinnedNode.Dispose();
            foreach (IntPtr pin in pins.Values) CloseHandle(pin);
        }
    }
}
