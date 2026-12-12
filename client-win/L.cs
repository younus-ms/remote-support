using System;
using System.Collections.Generic;

namespace RemoteSupport
{
    /// <summary>
    /// All user-facing text of the Windows client, Arabic and English.
    /// The language is chosen on first run (or in the Language menu) and saved
    /// in settings.json next to the program.
    /// </summary>
    public static class L
    {
        public static string Lang = "ar";

        static readonly Dictionary<string, string[]> T = new Dictionary<string, string[]>
        {
            // key, [arabic, english]
            { "app",            new[]{ "دعم فني عن بُعد", "Remote Support" } },
            { "subtitle",       new[]{ "برنامج جهاز العميل", "Client application" } },
            { "code_label",     new[]{ "كود الجلسة", "Session code" } },
            { "code_hint",      new[]{ "أعط هذا الكود للفني. الكود يتغيّر كل مرة تفتح البرنامج.", "Give this code to the technician. A new code is issued every time the program starts." } },
            { "copy",           new[]{ "نسخ الكود", "Copy code" } },
            { "status_waiting", new[]{ "جاهز — في انتظار الفني", "Ready - waiting for a technician" } },
            { "status_offline", new[]{ "غير متصل بالسيرفر", "Not connected to the server" } },
            { "status_live",    new[]{ "الجلسة شغّالة", "Session live" } },
            { "status_connecting", new[]{ "جارٍ الاتصال بالسيرفر...", "Connecting to the server..." } },
            { "perms",          new[]{ "ما تسمح بمشاركته", "What you allow to be shared" } },
            { "perm_view",      new[]{ "مشاهدة الشاشة", "Screen view" } },
            { "perm_control",   new[]{ "التحكم في الماوس والكيبورد", "Mouse and keyboard control" } },
            { "perm_clipboard", new[]{ "مشاركة الحافظة", "Clipboard sharing" } },
            { "perm_files",     new[]{ "استقبال ملفات من الفني", "Receiving files from the technician" } },
            { "end",            new[]{ "إنهاء الجلسة", "End session" } },
            { "approve_title",  new[]{ "طلب اتصال", "Connection request" } },
            { "approve_body",   new[]{ "الفني \"{0}\" من العنوان {1} يطلب الاتصال بهذا الجهاز.", "Technician \"{0}\" from {1} wants to connect to this computer." } },
            { "approve_note",   new[]{ "لن يبدأ أي شيء قبل موافقتك. يمكنك إنهاء الجلسة في أي وقت.", "Nothing starts until you approve. You can end the session at any time." } },
            { "approve_yes",    new[]{ "موافقة", "Approve" } },
            { "approve_no",     new[]{ "رفض", "Deny" } },
            { "live_with",      new[]{ "متصل الآن: {0}", "Connected: {0}" } },
            { "live_warning",   new[]{ "شاشتك تُشارَك الآن. أغلق الجلسة بزر الإنهاء عند الانتهاء.", "Your screen is being shared now. End the session when you are done." } },
            { "menu_session",   new[]{ "الجلسة", "Session" } },
            { "menu_new_code",  new[]{ "كود جديد", "New session code" } },
            { "menu_end",       new[]{ "إنهاء الجلسة", "End session" } },
            { "menu_exit",      new[]{ "خروج", "Exit" } },
            { "menu_settings",  new[]{ "الإعدادات", "Settings" } },
            { "menu_server",    new[]{ "عنوان السيرفر...", "Server address..." } },
            { "menu_quality",   new[]{ "جودة الصورة", "Image quality" } },
            { "menu_quality_low", new[]{ "منخفضة (أسرع)", "Low (faster)" } },
            { "menu_quality_med", new[]{ "متوسطة", "Medium" } },
            { "menu_quality_high", new[]{ "عالية", "High" } },
            { "menu_lang",      new[]{ "اللغة", "Language" } },
            { "menu_lang_ar",   new[]{ "العربية", "Arabic" } },
            { "menu_lang_en",   new[]{ "الإنجليزية", "English" } },
            { "menu_help",      new[]{ "مساعدة", "Help" } },
            { "menu_about",     new[]{ "عن البرنامج", "About" } },
            { "menu_logs",      new[]{ "فتح مجلد السجلات", "Open log folder" } },
            { "events",         new[]{ "الأحداث", "Events" } },
            { "file_incoming",  new[]{ "ملف وارد: {0}", "Incoming file: {0}" } },
            { "file_saved",     new[]{ "تم حفظ الملف في {0}", "File saved to {0}" } },
            { "clipboard_recv", new[]{ "تم استلام نص في الحافظة", "Clipboard text received" } },
            { "denied",         new[]{ "تم رفض الاتصال", "Connection denied" } },
            { "ended",          new[]{ "انتهت الجلسة ({0})", "Session ended ({0})" } },
            { "bad_server",     new[]{ "تعذر الاتصال بالسيرفر. تأكد من العنوان والشبكة.", "Cannot reach the server. Check the address and the network." } },
            { "about_text",     new[]{ "برنامج جهاز العميل لدعم فني عن بُعد.\nيبث الشاشة ويتيح التحكم بعد موافقتك فقط.\n\nالإصدار 1.0.0", "Remote support client application.\nStreams the screen and allows control only after you approve.\n\nVersion 1.0.0" } },
            { "ok",             new[]{ "موافق", "OK" } },
            { "cancel",         new[]{ "إلغاء", "Cancel" } },
            { "server_prompt",  new[]{ "عنوان السيرفر (مثال: ws://192.168.1.10:4100)", "Server address (for example ws://192.168.1.10:4100)" } },
            { "fps",            new[]{ "إطار/ث", "fps" } },
            { "sent",           new[]{ "المرسل", "Sent" } },
            { "sharing",        new[]{ "المشاركة", "Sharing" } },
        };

        public static string S(string key, params object[] args)
        {
            if (!T.TryGetValue(key, out var pair)) return key;
            var text = Lang == "en" ? pair[1] : pair[0];
            return args != null && args.Length > 0 ? string.Format(text, args) : text;
        }
    }
}
