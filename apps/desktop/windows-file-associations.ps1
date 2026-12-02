$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

public static class XunJieFileAssociations {
    [ComImport, Guid("f04061ac-1659-4a3f-a954-775aa57fc083"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAssocHandler {
        [PreserveSig] int GetName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        [PreserveSig] int GetUIName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        [PreserveSig] int GetIconLocation([MarshalAs(UnmanagedType.LPWStr)] out string path, out int index);
        [PreserveSig] int IsRecommended();
        [PreserveSig] int MakeDefault([MarshalAs(UnmanagedType.LPWStr)] string description);
        [PreserveSig] int Invoke(IDataObject data);
    }

    [ComImport, Guid("973810ae-9599-4b88-9e4d-6ee98c9552da"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IEnumAssocHandlers {
        [PreserveSig] int Next(uint count, out IAssocHandler handler, out uint fetched);
    }

    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem {
        [PreserveSig] int BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IDataObject data);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int SHAssocEnumHandlers(string extension, uint filter, out IEnumAssocHandlers handlers);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);

    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int AssocQueryStringW(uint flags, uint value, string association, string extra, StringBuilder output, ref uint length);

    public sealed class Application {
        public string id { get; set; }
        public string name { get; set; }
        public bool @default { get; set; }
    }

    public static Application[] Run(string path, string requestedApplication) {
        string extension = Path.GetExtension(path);
        uint defaultLength = 4096;
        var defaultPath = new StringBuilder((int)defaultLength);
        AssocQueryStringW(0, 2, extension, "open", defaultPath, ref defaultLength);
        IEnumAssocHandlers handlers;
        Marshal.ThrowExceptionForHR(SHAssocEnumHandlers(extension, 0, out handlers));
        var results = new List<Application>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        IAssocHandler handler;
        uint fetched;
        while (handlers.Next(1, out handler, out fetched) == 0 && fetched == 1) {
            string id, name;
            if (handler.GetName(out id) != 0 || String.IsNullOrWhiteSpace(id)) continue;
            if (handler.GetUIName(out name) != 0 || String.IsNullOrWhiteSpace(name)) continue;
            if (!seen.Add(id)) continue;
            if (String.Equals(id, requestedApplication, StringComparison.OrdinalIgnoreCase)) {
                var shellItemId = typeof(IShellItem).GUID;
                IShellItem item;
                Marshal.ThrowExceptionForHR(SHCreateItemFromParsingName(path, IntPtr.Zero, ref shellItemId, out item));
                var dataHandler = new Guid("b8c0bd9f-ed24-455c-83e6-d5390c4fe8c4");
                var dataId = typeof(IDataObject).GUID;
                IDataObject data;
                Marshal.ThrowExceptionForHR(item.BindToHandler(IntPtr.Zero, ref dataHandler, ref dataId, out data));
                Marshal.ThrowExceptionForHR(handler.Invoke(data));
                return new Application[0];
            }
            results.Add(new Application { id = id, name = name, @default = String.Equals(id, defaultPath.ToString(), StringComparison.OrdinalIgnoreCase) });
        }
        if (!String.IsNullOrEmpty(requestedApplication)) throw new InvalidOperationException("The application does not handle this file type.");
        return results.ToArray();
    }
}
'@
$applications = [XunJieFileAssociations]::Run($env:XUNJIE_ASSOCIATION_FILE, $env:XUNJIE_ASSOCIATION_ID)
ConvertTo-Json -InputObject @($applications) -Compress
