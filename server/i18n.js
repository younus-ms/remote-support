'use strict';
/*
 * i18n.js - Server-side messages in Arabic and English.
 *
 * The user picks the default language in Settings; each UI has a language
 * switch that overrides it for that screen. The server returns a message code
 * plus both translations, so a client in English can show an error that was
 * raised while the default language was Arabic.
 */

const MESSAGES = {
  'bad-code': { ar: 'كود الجلسة غير صحيح أو انتهت صلاحيته.', en: 'Session code is wrong or expired.' },
  'session-busy': { ar: 'هذه الجلسة مشغولة بفني آخر.', en: 'This session is already taken by another technician.' },
  'request-pending': { ar: 'طلب الاتصال مرسل بالفعل، في انتظار موافقة العميل.', en: 'A connection request is already waiting for the client to approve.' },
  'too-many-attempts': { ar: 'محاولات كثيرة خاطئة. جرّب بعد قليل.', en: 'Too many wrong attempts. Try again later.' },
  'insufficient-balance': { ar: 'الرصيد لا يكفي لبدء جلسة.', en: 'Not enough balance to start a session.' },
  'invalid-card': { ar: 'كارت غير صحيح.', en: 'Invalid card.' },
  'card-used': { ar: 'هذا الكارت مستخدم من قبل.', en: 'This card has already been used.' },
  'card-expired': { ar: 'انتهت صلاحية الكارت.', en: 'This card has expired.' },
  'control-not-granted': { ar: 'العميل لم يسمح بالتحكم في هذه الجلسة.', en: 'The client did not allow control in this session.' },
  'clipboard-not-granted': { ar: 'العميل لم يسمح بمشاركة الحافظة.', en: 'The client did not allow clipboard sharing.' },
  'files-not-granted': { ar: 'العميل لم يسمح بنقل الملفات.', en: 'The client did not allow file transfer.' },
  'unauthorized': { ar: 'الجلسة منتهية، سجّل الدخول من جديد.', en: 'Session expired, sign in again.' },
  'bad-credentials': { ar: 'اسم المستخدم أو كلمة المرور غير صحيحة.', en: 'Wrong username or password.' },
  'account-locked': { ar: 'الحساب مقفول مؤقتاً بعد محاولات فاشلة.', en: 'Account locked after failed sign-in attempts.' },
  'not-found': { ar: 'غير موجود.', en: 'Not found.' },
  'invalid-input': { ar: 'بيانات غير صحيحة.', en: 'Invalid input.' },
  'server-error': { ar: 'خطأ في السيرفر.', en: 'Server error.' },
};

function t(code, lang = 'ar') {
  const entry = MESSAGES[code];
  if (!entry) return { code, message: code };
  return { code, message: entry[lang] || entry.ar, messages: entry };
}

module.exports = { t, MESSAGES };
