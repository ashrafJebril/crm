# ريبورت الفجوات: tkana مقابل respond.io

> **التاريخ:** 19/12/2026. **البرانش:** `feat/messenger-ad-referral` (يعني `main` + commit واحد).
> **الطريقة:** 5 وكلاء قرأوا الكود الفعلي (backend + frontend + schema + specs)، وكل بند بالمقارنة مع ملف `respond-io-analysis.md` صار إله حكم ودليل `file:line`.
> **الرموز:** ✅ موجود، 🟡 جزئي، ❌ مش موجود.
> **المسارات:** BE = `backend/src`، FE = `src/screens`.

---

## 0. الخلاصة

| الموديول | ✅ | 🟡 | ❌ | ملاحظة |
|---|---|---|---|---|
| القنوات وMeta | 0 | 11 | 0 | كله جزئي؛ مسار Zernio أقوى بكثير من Meta-direct |
| الإعلانات وCAPI | 0 | 4 | 4 | ما في Orders ولا CAPI ولا TikTok events |
| الـInbox والمحادثة | 1 | 15 | 13 | ما في Snooze/Auto-close/Teams/Collaborators/Block |
| جهات الاتصال | 2 | 7 | 2 | ما في Merge ولا Lifecycle stages حقيقية |
| المستخدمين والإعدادات | 2 | 9 | 3 | ما في Teams ولا Presence |
| الـWorkflows | 1 | 12 | 24 | 10 من 11 trigger ناقصين، و13 من 18 خطوة |
| الـBroadcasts | 0 | 4 | 0 | قوية بس لقوالب واتساب |
| الـAI Agents | 1 | 9 | 5 | Agent واحد، والـruntime على منصة l برّا الـCRM |
| التقارير | 0 | 3 | 1 | تقريرين مركّبين مقابل 11 |
| الـAPI والـWebhooks والتكاملات | 0 | 6 | 0 | كله جزئي |

**أكبر 10 فجوات (حسب الأثر على شغل محل زي The Secret):**
1. **حلقة البيع لميتا مقطوعة:** ما في جدول Orders، ولا Meta CAPI (Purchase/Lead)، ولا ROAS لكل إعلان.
2. **Meta-direct لفيسبوك وإنستغرام ضعيف:**
   - الـecho بينرمى.
   - المرفقات بتنحفظ `"[attachment]"`.
   - الـread والـdelivery بيتجاهلوا.
   - ما في HUMAN_AGENT ولا نافذة 7 أيام.
   - صفحة وحدة بس لكل workspace.
3. **ما في بطاقات ريل/بوست/ستوري** (`ig_reel`، `ig_post`، `story_mention`، `story_reply`). و`Message.attach` = ID واحد بدون metadata.
4. **مراحل الـLifecycle ثابتة بالكود** (5 كلمات): ما في محرر، ولا Won/Lost، ولا history، ولا funnel.
5. **محرك الـWorkflows صغير:**
   - الـruns مش مربوطة بجهة اتصال (ما في `contactId`).
   - ما في triggers للمحادثة/الـtag/الـfield/الـlifecycle/الإعلان.
   - ما في Ask/Assign/Close/Comment/HTTP/CAPI.
6. **حالة المحادثة:** ما في Snooze، ولا Auto-close حقيقي، ولا تصنيفات إغلاق، ولا نافذة ملاحظات الإغلاق. والـsentiment بينحسب بس ما بيبين بالواجهة.
7. **التوزيع:** ما في Teams، ولا Collaborators، ولا تعيين للـAI، ولا round-robin/online-only، ولا Presence.
8. **الـTimeline ما فيه أحداث نظام:** فتح من إعلان، تغيير مرحلة، workflow بلّش/خلص، تعيين، CAPI، إغلاق.
9. **الـAI Agent:**
   - واحد بس لكل workspace.
   - ما بيقدر يعيّن أو يعلّق أو يسكّر.
   - ما بيوصله سياق الإعلان والملاحظات.
   - ما في follow-ups تلقائية ولا debounce قابل للإعداد.
10. **التقارير:** ما في Messages، ولا Contacts، ولا Assignments، ولا Leaderboard (مع الـAI)، ولا Lifecycle funnel، ولا تحميل CSV/PNG.

---

## 1. حقائق معمارية لازم تنعرف قبل البناء

| الحقيقة | الأثر |
|---|---|
| **الـAI اللي بيرد على الزبونة شغّال على منصة خارجية (l / Kewy)**. الـCRM بيبعت الرسالة والمرفقات (`BE/integrations/l-agent.service.ts:141-180`)، وبيعطي l أدوات عبر MCP (`BE/mcp-server/mcp-tools.factory.ts`) | أي ميزة AI زي respond.io (wait time، follow-ups، تمرير السياق، tokens لكل turn) يا بتنبنى على l، يا بننقل الـruntime للـCRM. **قرار لازم ينأخذ.** |
| **في مسارين لاستقبال رسائل ميتا:** Zernio (aggregator، كامل نسبياً) وMeta-direct (`whatsapp.service.ts` + `meta-webhooks.service.ts` بـ346 سطر بس) | الفجوات أغلبها بمسار Meta-direct. لازم نوصّله لمستوى Zernio |
| `WorkflowRun` ما فيه `contactId` (`schema.prisma:1078`) | ما في منع re-entry، ولا "once per contact"، ولا exit conditions، ولا سجل لكل زبونة، ولا "Ongoing workflows" بالمحادثة |
| موديول `BE/lifecycle/` = **رسائل تلقائية** (تأكيد حجز، تذكير…)، مش مراحل. والمراحل الحقيقية قائمة ثابتة بـ`BE/contacts/contact-name.ts:49` | محتاجين موديل `LifecycleStage` جديد. والاسم الحالي متضارب |
| ما في موديل `Team`. و"Team" بالواجهة = أعضاء الـworkspace | Teams شرط مسبق لـTeam inbox والتعيين والرؤية والتقارير |
| الـrealtime = event واحد عام `inbox.activity` بدون بيانات، والواجهة بتعيد تحميل القائمة كاملة (`Inbox.tsx:2882-2901`) + poll كل 30 ثانية | ما بينفع لـtyping أو presence أو عدّادات دقيقة على حجم كبير |
| `Conversation.unread` عدّاد واحد مشترك لكل الموظفين | ما في "مقروء" لكل مستخدم |
| برانش `feat/mobile-app` فاضية (0 commits زيادة على main، و537 ورا) | ما في تطبيق موبايل أبداً |

---

## 2. القنوات واستقبال رسائل ميتا

| # | البند | الحالة | الموجود | الناقص |
|---|---|---|---|---|
| 1 | ربط IG / Messenger / WA (OAuth، Embedded Signup)، الـhealth، التوكنات | 🟡 | Embedded Signup لواتساب (cloud + coexistence)، OAuth لفيسبوك + اكتشاف IG، توكنات مشفرة، health checks لواتساب (`BE/channels/health/*`) | Health/تنبيهات انتهاء/Refresh permissions **لفيسبوك وإنستغرام**. Meta-direct بيسمح **بصفحة وحدة بس** (`@@unique([workspaceId, platform])` `schema.prisma:817`) |
| 2 | توقيع `X-Hub-Signature-256`، تخزين الـwebhook الخام، منع التكرار | 🟡 | التوقيع مطبّق (`common/meta-signature.util.ts`). منع التكرار بـ`metaMessageId` | **ما في جدول webhooks خام ولا replay.** منع التكرار find-then-insert بدون unique index، فممكن يتكرر (race) |
| 3 | الـecho: يتخزّن صادر، بدون فتح محادثة أو أتمتة أو نافذة | 🟡 | WA coexistence وZernio بيخزّنوه صح، والنافذة بتنحسب من الوارد بس | **Meta-direct FB/IG بيرمي الـecho** (`meta-webhooks.service.ts:166,211`). وecho بدون محادثة **بيفتح محادثة**. وecho Zernio بيحرّك الـpipeline |
| 4 | أنواع المرفقات كبطاقات + cache للميديا | 🟡 | Zernio بينزّل كل مرفق ويخزّنه عنا. Reactions. بطاقات templates | Meta-direct WA ما بينزّل الميديا (`[image message]`)، وFB/IG بيخزّنوا `"[attachment]"`. **ما في بطاقات ig_post / ig_reel / story_mention / story_reply / share.** والستيكر = "Unsupported" |
| 5 | حالات الرسالة sent / delivered / read / failed | 🟡 | WA + Zernio كامل، مع علامات ✓ بالواجهة | Meta-direct FB/IG: مشتركين بـ`message_reads`/`deliveries` بس الـhandler بيتجاهلهم (`meta-webhooks.service.ts:164`) |
| 6 | نوافذ المراسلة | 🟡 | نافذة 24 ساعة لواتساب، والـcomposer بيتقفل ويقترح template | **ما في HUMAN_AGENT** (كل الإرسال `RESPONSE`)، ولا قاعدة الـ7 أيام لـIG، ولا تحذير بالـcomposer لـFB/IG |
| 7 | WhatsApp Coexistence / BSP ثاني | 🟡 | Coexistence + history sync + echoes | ما في WAME / 360dialog / Twilio |
| 8 | قوالب واتساب | 🟡 | إنشاء، ومزامنة، وstatus/quality/rejection، وAuth/OTP، وإرسال من الـInbox بمتغيرات | Carousel، وLTO، وCatalog/MPM، وFlows |
| 9 | رسوم واتساب ورصيد لكل WABA | 🟡 | محفظة وحدة للـworkspace (JOD) + شحن Stripe + بانر رصيد قليل | مش لكل WABA، وما في أسعار ميتا، ولا auto-recharge، و`debit` ما حدا بيستدعيه |
| 10 | قنوات ثانية | 🟡 | ✅ Telegram، وWebchat widget. TikTok عبر Zernio بس | SMS، وEmail كـinbox، وViber، وLINE، وWeChat، وCustom channel، ومكالمات (VoIP / WA / Messenger) |
| 11 | Growth widgets | 🟡 | سكربت webchat + رابط صفحة شات | مولّد QR، وروابط wa.me / m.me / ig.me، وزر موقع متعدد القنوات |

## 3. الإعلانات وCAPI

| # | البند | الحالة | الموجود | الناقص |
|---|---|---|---|---|
| 12 | التقاط referral الإعلان كصفوف + first/last touch | 🟡 | `AdSource` + `AdReferral` (صف لكل touch، مع ctwaClid، وإعادة استضافة الكرييتف، و70+ spec). البرانش الحالي ضاف Messenger/IG | ما في first/last touch على Contact، ولا raw payload، ولا adset_id/campaign_id. والمحادثة بتحفظ أول touch بس. وreferral لحاله (بدون رسالة) بينرمى، وZernio `referral.received` مش مدعوم |
| 13 | بطاقة الإعلان بالمحادثة | 🟡 | بطاقة ثابتة بالهيدر (`CtwaChip.tsx`) | بطاقة inline بمكان الرسالة، ولكل touch |
| 14 | مزامنة Marketing API | 🟡 | spend يومي لكل إعلان + backfill 90 يوم | impressions، وclicks، وmessaging conversations، وstatus، وname history. و`MetaLead` بدون importer |
| 15 | **جدول Orders / "سجّل طلب"** | ❌ | — | كله |
| 16 | **Meta CAPI** (Purchase/Lead، event_id، outbox، retry) | ❌ | — | كله |
| 17 | TikTok Events API | ❌ | — | كله |
| 18 | تقرير أداء الإعلانات | 🟡 | لكل إعلان: محادثات، وspend، وتكلفة المحادثة، ورسم يومي | مستوى Campaign/Adset، وHot leads، وorders، وrevenue، وCPA، وROAS، وfirst vs last، ونافذة attribution، وbackfill للـreferrals |
| 19 | Market routing (الأردن / فلسطين) | ❌ | — | كله |

## 4. الـInbox والمحادثة

| # | البند | الحالة | الموجود | الناقص |
|---|---|---|---|---|
| 1 | المجلدات + العدّادات | 🟡 | My inbox، وNeeds reply، وUnassigned، وكل قناة، وكل عضو، و"AI agent"، وPending، وClosed، وSpam… (`FE/inbox/inboxViews.ts`) | Collaborations، ومجلد لكل مرحلة Lifecycle، وTeam inbox، وCustom inbox محفوظ، وBlocked |
| 2 | فلترة / ترتيب / فلاتر متقدمة | 🟡 | فلاتر: assignee، وقناة، ورقم، وlabels، وtags، ومصدر إعلان، وlifecycle، وتاريخ. Needs reply ≈ Unreplied | حقول مخصصة، وlast interacted channel، و"الوقت من آخر رسالة"، وsentiment، ومجموعات AND/OR، و"Save as custom inbox" |
| 3 | بطاقة المحادثة + البحث | 🟡 | أيقونة القناة، والاتجاه، وغير المقروء، والمسؤول، وchip الإعلان | شارة Lifecycle. البحث ما بيدور بنص الرسائل الكامل ولا بالرقم |
| 4 | Real-time | 🟡 | event عام + refetch | payload للأحداث، وtyping للموظف (زبونة/AI)، وpresence. وشارة "Online" بالهيدر ثابتة بالكود |
| 5 | State machine + Snooze | 🟡 | human / pending_customer / resolved / closed / spam + reopen تلقائي بـDB trigger | **Snooze** (حالة، ووقت، وauto-unsnooze) |
| 6 | Auto-close | ❌ | sweep بيكتب `resolutionStatus` بس (ما بيغيّر `status`) | إغلاق فعلي + إعداد 30 دقيقة لـ14 يوم + قواعد المؤقّت |
| 7 | ملاحظات الإغلاق + ملخص + sentiment | 🟡 | الـAI بيخزّن summary وsentiment وreason وtopics (`BE/resolution/`) | تصنيفات (اسم + وصف للـAI)، ونافذة الإغلاق بأوضاعها الأربعة، و`closed_by_source`. **الـsentiment مش ظاهر بالواجهة أبداً** |
| 8 | التعيين | 🟡 | لي، أو لعضو، أو إلغاء، مع version check وإشعار وwebhook | لفريق، أو لـAI agent، وسجل أحداث، وround-robin، وleast-open، وonline-only |
| 9 | بانر الـAI + Takeover | 🟡 | toggle تشغيل/إيقاف/إيقاف مؤقت، ورد الموظف بيوقف الـAI | بانر "نور ماسكة المحادثة" + زر Takeover صريح (يوقف ويعيّن لي) |
| 10 | Collaborators | ❌ | — | كله |
| 11 | Lifecycle بالهيدر + Ctrl+L | ❌ | شريط 4 مراحل **ثابت بالكود** بالـrail (`Inbox.tsx:2449-2525`) | كله (بيعتمد على بند Lifecycle stages) |
| 12 | Block contact | ❌ | "blocked" كقيمة lifecycle بس | Block فعلي + كتم الوارد + إيقاف الأتمتة |
| 13 | Ongoing workflows بالمحادثة | ❌ | — | بيعتمد على `WorkflowRun.contactId` |
| 14 | اختصارات | 🟡 | Ctrl+K، وCtrl+J، وEnter | Close / Assign / Snooze / Lifecycle… |
| 15 | Timeline موحّد | 🟡 | ملاحظات + أحداث تذاكر وحجوزات بالـstitched view | أحداث: فتح (من إعلان)، وlifecycle، وworkflow، وتعيين، وحالة، وCAPI، وإغلاق |
| 16 | تعليقات داخلية + @mention | ✅ | `Note` + mentions + threads + إشعار (19 spec) | — |
| 17 | بحث بالمحادثة، ومرفقات، وActivities، ولوحة جهة الاتصال، وMerge | 🟡 | tags قابلة للتعديل، وملاحظات، وتذاكر/حجوزات | بحث داخل المحادثة، ولوحة مرفقات، وActivities بفلتر تاريخ، وتعديل الحقول inline، واقتراحات دمج |

### 4.1 الـComposer

| # | البند | الحالة | الموجود | الناقص |
|---|---|---|---|---|
| 18 | تبديل القناة | ❌ | label "Replying from" | كله |
| 19 | Snippets `/`، و`$` vars، و`:` emoji | 🟡 | `SavedReply` + قائمة `/` | ملفات وtopics ومتغيرات بالـsnippet، وقائمة `$`، وقائمة `:` |
| 20 | AI Assist (مسودة) | 🟡 | عبر درج الـcopilot بس | زر بالـcomposer + 👍/👎 + قواعد التعطيل |
| 21 | AI Prompts (tone / translate / grammar / simplify + custom) | ❌ | — | كله |
| 22 | مرفقات (≤50) + رسالة صوتية | 🟡 | مرفق **واحد**، وتشغيل الصوت الوارد + transcript | مرفقات متعددة، وتسجيل صوت |
| 23 | زر Summarize | 🟡 | starter بالـcopilot | زر مخصص |
| 24 | أزرار على الرسالة (copy / link / translate / reply / AI reply) | ❌ | "Flag" على ردود الـAI بس | كله |
| 25 | Template لما النافذة مسكّرة | 🟡 | واتساب كامل | HUMAN_AGENT / templates لـMessenger. وزر template إضافي بدون handler |

### 4.2 غيره

| # | البند | الحالة | ملاحظة |
|---|---|---|---|
| 26 | Follow-ups تلقائية للزبونة | ❌ | `FollowUps.tsx` = قائمة مهام للموظفين، مش رسائل مجدولة |
| 27 | تطبيق موبايل | ❌ | في layout متجاوب للموبايل + إشعارات متصفح بس |
| 28 | مقروء لكل مستخدم | ❌ | عدّاد مشترك |
| 29 | مكالمات | ❌ | زر Call بدون handler |

## 5. جهات الاتصال والـLifecycle

| # | البند | الحالة | الموجود | الناقص |
|---|---|---|---|---|
| 1 | الجدول (أعمدة، وpagination، وترتيب) | 🟡 | 25/50/100 بالصفحة | إخفاء/إظهار أعمدة، وتفضيل لكل مستخدم، وحقول مخصصة كأعمدة، وترتيب |
| 2 | الفلاتر والـSegments | 🟡 | فلتر الجدول (AND بس) + محرر Audiences قوي (AND/OR متداخل، قناة، last_active) | AND/OR بالجدول، وقناة، و"الوقت من آخر وارد"، وsentiment، و"Save as Segment" من الجدول |
| 3 | إجراءات جماعية | ✅ | حذف، وtags، وowner، وpipeline، وexport | — |
| 4 | استيراد CSV | 🟡 | upload / mapping / run بالخلفية + resume + إشعار | أوضاع (update only / duplicates)، والـContact ID كمعرّف، و"Do not overwrite" لكل عمود، وtag تلقائي للدفعة. وملف الأخطاء محدود بـ50 |
| 5 | **Merge / Unmerge / اقتراحات** | ❌ | — | كله |
| 6 | Block / قائمة المحظورين / حذف | 🟡 | الحذف شغّال | Block فعلي + قائمة Blocked |
| 7 | بروفايل جهة الاتصال | 🟡 | درج فيه نشاطات وحقول وtimeline | هوية لكل قناة (active/inactive)، وتعديل tags بالدرج |
| 8 | الحقول المخصصة | 🟡 | text، وnumber، وdate، وselect، وboolean | Email، وURL، وTime، وkey قابل للتعديل (من عربي)، وvisibility، و**متغيرات `$contact.x` بالـworkflows والـAI** |
| 9 | إدارة الـTags | ✅ | CRUD + لون + دمج | — |
| 10 | **مراحل الـLifecycle** | ❌ | قائمة ثابتة: lead / customer / churned / patient / blocked | مراحل قابلة للتعديل (ترتيب، وemoji، ووصف للـAI، وdefault، وWon، وLost، وإخفاء) + جدول history (funnel، ووقت كل مرحلة) |
| 11 | `created_source` | 🟡 | نص حر | enum: paid_ad / incoming / echo / import / api |

## 6. المستخدمين والصلاحيات والإعدادات

| # | البند | الحالة | الموجود | الناقص |
|---|---|---|---|---|
| 12 | الأدوار والقيود | 🟡 | owner / admin / agent / viewer + **أدوار مخصصة بمصفوفة** (أحسن من respond.io)، ورؤية المحادثات all/assigned | رؤية **جهات الاتصال** (all/team/own)، ونطاق team، وتقييد المكالمات، وإخفاء الرقم/الإيميل |
| 13 | أدوار المؤسسة + أكثر من workspace | 🟡 | مستخدم بأكثر من workspace + switcher | موديل Organization + أدوار Admin / Billing / User admin |
| 14 | **Teams + Team inbox** | ❌ | — | كله |
| 15 | الدعوات / الإلغاء / منع تعديل دورك | ✅/🟡 | الدعوات كاملة | منع تعديل دورك موجود بالواجهة بس (الـbackend ما بيمنع) |
| 16 | **Presence** (online/away، inactivity، last seen) | ❌ | عمود `User.status` ما حدا بيكتب فيه | كله |
| 17 | إعدادات الـworkspace العامة | 🟡 | الاسم، واللغة، والـtimezone، والشعار | inactivity timeout، وweekly recap |
| 18 | الإعدادات الشخصية | ✅/🟡 | البروفايل، وكلمة السر، وTOTP 2FA | اللغة والـtheme محفوظين بالجهاز بس |
| 19 | تفضيلات الإشعارات | 🟡 | inApp + sound لكل نوع | إيميل، وpush للموبايل، ونطاقات (all / assigned / mentions / off) |
| 20 | الأمان | 🟡 | 2FA، وreset 2FA للعضو، وSSO bridges | فرض 2FA، وSAML، وtoggle موافقة على وصول الدعم |
| 21 | مكتبة الملفات | ✅ | `Media` كاملة | الربط من الـworkflows |
| 22 | **Data export jobs** | 🟡 | CSV جهات اتصال متزامن (≤10k) + حماية CSV injection | jobs بالخلفية، وسجل، ورابط 7 أيام، ومدى تاريخ، وتصدير المحادثات/الرسائل/الرسائل الفاشلة |
| 23 | الفوترة والاستخدام | 🟡 | خطة، وقفل دفع، ومحفظة، وعدّادات (الفوترة عند Kewy) | عدّاد MAC، والحصص كلها null |
| 24 | Audit log | 🟡 | الأعضاء، والأدوار، والـworkspace، والـAPI keys، والـwebhooks | حذف جهات الاتصال، والتصدير، والاستيراد، والإعدادات، والتكاملات |

## 7. الـWorkflows

**الوضع الحالي:** حوالي 1,100 سطر محرك، و8 خطوات (`condition`، و`ai_condition`، و`send_whatsapp`، و`send_whatsapp_template`، و`ask_agent`، و`update_data`، و`notify_staff`، و`delay`)، و12 trigger، و119 spec.

### 7.1 المحرك

| # | البند | الحالة | الناقص |
|---|---|---|---|
| 1 | Draft / Published / Stopped + versioning + duplicate + import/export | 🟡 | بس draft/active. كل run بياخد snapshot (يعني التعديل ما بيكسر الجاري ✅). ناقص: Stopped، وسجل نسخ، وduplicate، وJSON import/export. **وإيقاف workflow ما بيلغي الـruns المنتظرة** |
| 2 | Trigger + graph + canvas + فروع typed | 🟡 | Canvas شجري خاص (بدون React Flow). ما في jumps أو merges، وما في حد 100. الفروع yes/no بس (ما في success/failure/timeout) |
| 3 | نموذج الـrun | 🟡 | **ما في `contactId`**، ولا منع re-entry، ولا انتظار رد/assign queue، ولا حد عمر، ولا حماية من اللوب |
| 4 | شاشة الـruns | 🟡 | آخر 50 run. ناقص: عدّادات على الخطوات، وفلاتر، وسجل لكل زبونة |
| 5 | الإعدادات (stop لزبونة، exit conditions، once per contact) | ❌ | — |
| 6 | Test mode | 🟡 | payload JSON بالإيد، وبيبعت فعلياً |
| 7 | معرض القوالب | 🟡 | 7 قوالب. ناقص: welcome، وaway + ساعات الدوام، وround robin، وإعلانات، وCAPI |

### 7.2 الـTriggers

| Trigger | الحالة | ملاحظة |
|---|---|---|
| Conversation Opened | ❌ | |
| Conversation Closed | ❌ | |
| Contact Tag Updated | ❌ | |
| Contact Field Updated | ❌ | |
| Shortcut (فورم من الـInbox) | ❌ | |
| Incoming Webhook | 🟡 | موجود + HMAC، بس بدون JSON path لتحديد جهة الاتصال |
| Click-to-Chat Ads | ❌ | الـreferral بينحفظ بس ما بيوصل للـworkflows |
| Manual (من workflow / AI) | ❌ | |
| TikTok ads | ❌ | |
| Lifecycle Updated | ❌ | |
| Call Ended | ❌ | |
| **عندنا وزيادة عليهم** | ✅ | `message_received` على كل رسالة حتى لو المحادثة مفتوحة، و`schedule` (cron)، و`sale_completed`، وtickets، وappointments |

### 7.3 الخطوات

| الخطوة | الحالة | ملاحظة |
|---|---|---|
| Send a Message | 🟡 | واتساب بس. ما في اختيار قناة، ولا ميديا، ولا failure branch |
| Ask a Question | ❌ | ما في خطوة بتستنى رد |
| Assign To | ❌ | |
| Branch | 🟡 | قاعدة وحدة، و4 معاملات نصية، وyes/no. بتقرأ الـpayload بس، مش بيانات جهة الاتصال الحية |
| Update Contact Tag | ✅ | |
| Update Contact Field | 🟡 | 6 حقول ثابتة. ما في حقول مخصصة، والـvalue ما بتحل المتغيرات (`resolveVariables`) |
| Open / Close Conversation | ❌ | |
| Add Comment | ❌ | |
| Jump To | ❌ | |
| Wait | 🟡 | دقائق/ساعات/أيام، بدون ثواني وبدون حد 7 أيام |
| Trigger Another Workflow | ❌ | |
| Date & Time / ساعات الدوام | ❌ | ساعات الدوام مش موجودة بالـbackend أبداً |
| HTTP Request | ❌ | |
| Google Sheets | ❌ | |
| Send CAPI Event | ❌ | |
| TikTok event | ❌ | |
| **عندنا وزيادة عليهم** | ✅ | `ask_agent` (سؤال للـAI والجواب متغير)، و`ai_condition`، و`move_ticket_stage` |

## 8. الـBroadcasts

| # | البند | الحالة | الموجود | الناقص |
|---|---|---|---|---|
| 38 | القائمة والحالات والتقويم والـlabels | 🟡 | 7 حالات، وجدول، وKPIs، وصفحة تفاصيل فيها funnel وأسباب فشل وردود | عرض Calendar، وLabels |
| 39 | الـWizard | 🟡 | Audience / Message / Schedule / Review، و**preview للوصول وتوزيع على حتى 10 أرقام** (أحسن منهم)، وthrottle داخلي | فلاتر جديدة inline، واختيار القناة / last interacted، وMessenger وقنوات ثانية، وإرسال تجريبي لجهة اتصال، وtoggle "اللي تفاعلوا قبل"، وsend rate يحدده المستخدم |
| 40 | Clone / Cancel / Delete / Export | 🟡 | Cancel حتى للـrunning (**أحسن منهم**)، وExport CSV | Clone، وإلغاء المجدول يرجّعه Draft |
| 41 | حالة كل مستلم، وسجل الفشل، والحدود، والنافذة، ومنع التكرار | 🟡 | queued → replied/failed + كود السبب، ومنع تكرار، وopt-out | الحد الشهري بينعد بس ما بيمنع (الحصص null) |

## 9. الـAI Agents

| # | البند | الحالة | الموجود | الناقص |
|---|---|---|---|---|
| 1 | أكثر من Agent، وdefault agent، والـAI كـassignee | ❌ | `AgentSettings` واحد لكل workspace + `answerAll` | قائمة agents، والـAI كـassignee/مجلد/بُعد بالتقارير |
| 2 | قوالب (Receptionist / Sales / Support) | ❌ | wizard يتعلّم من موقع | القوالب |
| 3 | محرر التعليمات (@mention، `$contact`، templates، Optimize) | 🟡 | textarea بـ4000 حرف + persona | كل الأدوات |
| 4 | Skills مع "متى وكيف" | 🟡 | booking، وrecords، وphotos، وtickets، وlead_capture، وHTTP عبر l، وOdoo/MCP | assign، وcomment، وclose، وtrigger workflow، وlifecycle بمراحل مسموحة، ومكالمات، وoutbound، وحقول مخصصة. وما في حقل "متى تستعمل" لكل tool |
| 5 | مصادر المعرفة | ✅ | ملفات، ومواقع مع resync، وFAQ، وحدود | (الـembeddings على l) |
| 6 | Wait time / debounce | 🟡 | تجميع الرسائل اللي بتوصل أثناء turn شغّال (Telegram / webchat بس) | نافذة انتظار قابلة للإعداد على كل المسارات |
| 7 | **Follow-ups تلقائية** | ❌ | — | كله |
| 8 | لوحة Test | 🟡 | sandbox + tool calls + reset + dry_run على l | جهة اتصال وهمية قابلة للتعديل، وregression tests محفوظة |
| 9 | Review checker | ❌ | (في صفحة Training لتصحيح الردود، شي مختلف) | كله |
| 10 | Draft / Published / History / Rollback | ❌ | — | كله |
| 11 | Vision / captions / صوت | 🟡 | صور وصوت لـl + transcript | Telegram/webchat نص بس، وكابشن الريل والستوري |
| 12 | Handoff صامت، والـAI بيوقف لما الموظف يرد | 🟡 | رد الموظف بيوقف الـAI، والـescalation ما بيبعت شي | خيار صامت/معلن، وأداة handoff/assign لـl |
| 13 | الـAI بيقرأ الملاحظات والـtags والـreply-to والإعلان | 🟡 | الـtags عبر `get_contact` | الملاحظات والـreply-to والإعلان ما بيوصلوا |
| 14 | سجل كل turn والكريدت | 🟡 | `AgentToolCall` + عدّاد `ai_reply` | prompt/tokens/cost لكل turn، وحدود كريدت |
| 15 | AI Assist، وAI Prompts، والملخص، وملاحظات الإغلاق | 🟡 | مسودة copilot + ملخص/sentiment تلقائي | prompts بالـcomposer، وملاحظات إغلاق |

## 10. الداشبورد والتقارير

| # | البند | الحالة | الموجود | الناقص |
|---|---|---|---|---|
| 16 | الداشبورد | 🟡 | محادثات مع % مقابل الفترة السابقة، وقنوات، ونشاط، ومنتظرين | عدّادات مراحل Lifecycle، وقائمة assigned/unassigned، وحضور الفريق وحمله |
| 17 | 11 تقرير | 🟡 | Support insights (FRT، وheatmap، وAI resolution، وفريق) + Sales insights (funnel، وlost reasons، وreps) + تقرير الحملات | Messages، وContacts، وAssignments + log، وLeaderboard مع الـAI، وUsers + comment log، وCalls، وLifecycle (conversion، ووقت التحويل، وtransitions) |
| 18 | ميزات مشتركة | 🟡 | 7/30/90 + custom، وtimezone، وفلتر قناة/pipeline | مقارنة بالفترة السابقة، وgroup-by، وتحميل SVG/PNG/CSV، وlogs مفصلة |
| 19 | Weekly recap email | ❌ | — | كله |

## 11. الـAPI والـWebhooks والتكاملات

| # | البند | الحالة | الموجود | الناقص |
|---|---|---|---|---|
| 20 | API keys، وrate limit، وpaging، والمعرّفات | 🟡 | 25 مفتاح، و600/دقيقة، وscopes، و`Retry-After` | headers `X-RateLimit-*`، وcursor، و`id:/email:/phone:` |
| 21 | تغطية الـendpoints | 🟡 | contacts، وtags، وmessages، وsend، وassign/status، وnotes، وtemplates، وcustom fields | upsert، وmerge، وcontact channels، وclose + category، وclosing notes، وusers/channels/custom-field CRUD بالمفتاح |
| 22 | Webhooks صادرة | 🟡 | 7 أحداث، وHMAC + event id، وretries بـ6 محاولات، وauto-disable، وredeliver | message.sent، وconversation.opened/closed، وcontact.updated، وlifecycle.updated، وtag.updated، وcomment.created، وcall. والتنبيه in-app بس |
| 23 | MCP server | 🟡 | أدوات الـAI agent | إدارة الـCRM بشكل عام |
| 24 | كتالوج التكاملات | 🟡 | Odoo، وcustom MCP، وwebhook، وAPI | Zapier، وMake، وn8n، وGoogle Sheets/Calendar، وCal.com، وHubSpot (مخفي)، وSalesforce، وShopify، وWooCommerce |
| 25 | SDK / Docs | 🟡 | `public/developers.html` (18 route) | OpenAPI، وSDK، وأغلب الـroutes مش موثّقة |

---

## 12. وين إحنا أقوى من respond.io (لازم ما نخسرها)
- **أدوار مخصصة بمصفوفة صلاحيات** (respond.io: 3 أدوار ثابتة بس) + **Audit log**.
- **Trigger على كل رسالة واردة حتى بمحادثة مفتوحة** + **cron trigger** (الاثنين من المشاكل اللي سجّلناها عليهم).
- `ai_condition` و`ask_agent` بالـworkflows.
- **الـBroadcast:** preview للوصول، وتوزيع على 10 أرقام، و**Cancel للشغّال**.
- **إعادة استضافة كرييتف الإعلان** + backfill للـspend 90 يوم.
- Tickets / Pipelines / Bookings / Odoo / HJZ، وصفحة **Training** لتصحيح ردود الـAI، وCopilot للموظف.
- قنوات Telegram وWebchat.
- إعادة محاولات للـwebhooks أطول (6 محاولات على ساعات، مقابل 3 دقائق عندهم).

## 13. أخطاء لقيناها أثناء القراءة (بتنصلّح بغض النظر)
1. فقاعة رسالة الموظف بتعرض **اسم اللي فاتح الشاشة** مش المرسل الحقيقي، مع إنه `Message.sentById` موجود (`FE/Inbox.tsx:1203`).
2. منع التكرار بدون unique index على `Message.metaMessageId`، فممكن تتكرر رسالة إذا وصل الـwebhook مرتين بنفس اللحظة.
3. إيقاف workflow (deactivate) **ما بيلغي الـruns المنتظرة**، فبتشتغل بعدين (`BE/workflows/workflows.service.ts:239-242`).
4. خطوة `update_contact_field` ما بتمرر القيمة على `resolveVariables`.
5. Meta-direct FB/IG: الـreads والـdeliveries بيتجاهلوا، والـreferral المستقل بينرمى (`meta-webhooks.service.ts:164`).
6. منع تعديل دورك موجود بالواجهة بس؛ الـbackend ما بيفحص.
7. أزرار بدون handler: `⋯` بالهيدر (`Inbox.tsx:1687`)، وCall (`:2498`)، وزر الـtemplate الإضافي (`:1986`). وشارة "Online" ثابتة (`:1600`).

---

## 14. خطة البناء المقترحة (مراحل، كل مرحلة بتعتمد على اللي قبلها)

### المرحلة 0: الأساسات (data model)
- `LifecycleStage` + `ContactLifecycleHistory` (وإعادة تسمية موديول "lifecycle messages" الحالي لتجنّب التضارب).
- `Team` + `TeamMember`، و`ConversationCollaborator`، و`ConversationEvent` (لأحداث الـtimeline والتقارير).
- `WorkflowRun.contactId` + `conversationId` + unique للـrun الفعّال.
- `Message.attachments` (JSON منظّم) + unique index على `metaMessageId` + جدول `WebhookEventRaw`.
- `UserPresence` + realtime events بـpayload.

### المرحلة 1: القيمة الأساسية لمحل زي سيكرت
- **Meta-direct FB/IG بمستوى Zernio:**
  - echo، ومرفقات (cache)، وreads/deliveries، وreferral المستقل.
  - **بطاقات ريل/بوست/ستوري**.
  - HUMAN_AGENT + نافذة 7 أيام.
  - أكثر من صفحة لكل workspace.
- **Orders + Meta CAPI** (Purchase/Lead، outbox، retry، حدث بالـtimeline) + first/last touch.
- **حالة المحادثة:**
  - Snooze.
  - Auto-close حقيقي.
  - تصنيفات الإغلاق + نافذة الإغلاق + `closed_by_source`.
  - إظهار الـsentiment.
- **التوزيع:** فرق، وAI كـassignee، وround-robin / least-open / online-only، وTakeover.
- **Workflows:**
  - triggers: Conversation opened/closed، وlifecycle، وtag، وfield، وclick-to-chat ad، وmanual.
  - steps: Assign، وOpen/Close، وComment، وBranch متقدم، وحقول مخصصة + متغيرات، وCAPI، وHTTP، وساعات الدوام، وAsk a Question، وJump، وTrigger workflow.
  - failure/timeout branches، وexit conditions، وonce per contact.

### المرحلة 2: الـInbox والـComposer وجهات الاتصال
- **الـInbox:** Custom inboxes، ومجلدات Lifecycle/Team/Blocked، وCollaborators، وBlock، ومقروء لكل مستخدم، وtyping، واختصارات.
- **الـComposer:** مرفقات متعددة، وتسجيل صوت، وsnippets بمتغيرات وملفات، وزر AI Assist، وAI Prompts، وأزرار الرسالة، وتبديل القناة.
- **جهات الاتصال:** Merge/Unmerge + اقتراحات، وأعمدة قابلة للتخصيص، وفلاتر AND/OR + Save as segment، وأوضاع الاستيراد، وexport jobs.

### المرحلة 3: الـAI Agent
- أكثر من agent، وقوالب، وأدوات (assign / comment / close / lifecycle / trigger workflow).
- سياق الإعلان والملاحظات، وfollow-ups، وdebounce، وDraft/Publish/History، وReview checker، وregression tests.
- **(بيعتمد على قرار l، شوف 15.1)**

### المرحلة 4: التقارير والـAPI والتكاملات
- 11 تقرير + Ad performance (ROAS) + مقارنة + تحميل + logs.
- Weekly recap.
- Webhooks كاملة، وcursor، والمعرّفات، وupsert/merge، وOpenAPI.
- Sheets / Zapier / Make / n8n.
- إشعارات إيميل/push، وفرض 2FA، وMAC.

### المرحلة 5: الكبار
- تطبيق موبايل (Inbox + push + offline).
- مكالمات/VoIP.
- SMS، وEmail inbox، وViber، وLINE، وTikTok native.
- محفظة رسوم واتساب لكل WABA.

### الاختبار (لكل ميزة)
- Jest specs للـservice والـcontroller (نفس نمط الـrepo الحالي).
- اختبار end-to-end بتشغيل التطبيق فعلياً عبر skill `/verify` قبل كل commit.
- **Checklist القبول بقسم 22-B.10 و23-C و24.6 بملف التحليل** يتحوّل لـtest cases.

---

## 15. قرارات مطلوبة
1. **الـAI runtime:** نكمّل على منصة l ونطوّرها، أو ننقل حلقة الـAI (debounce، والسياق، والأدوات، والـfollow-ups) لجوّا الـCRM؟ هاد بيحدد نص المرحلة 3.
2. **نطاق "زي respond.io بالضبط":** هل المكالمات/VoIP، وSMS، وViber/LINE/WeChat، والموبايل native من ضمن النطاق هلأ، أو بعد المراحل 0–4؟
3. **محرر الـWorkflows:** نحوّله لـgraph حقيقي (React Flow) عشان Jump والفروع المتعددة والـmerge؟ (الشجري الحالي ما بيستوعبها.)
4. **البرانشات غير المدموجة:** `feat/messenger-ad-referral`، و`feat/ad-referral-raw-and-codes`، و`feat/pos-booking-button`، و`feat/samemha-order-confirm`، و`feat/booking-workflows-ui` وغيرها. ندمجها قبل البناء؟
