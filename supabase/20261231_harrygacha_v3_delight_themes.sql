-- =============================================================================
-- 俊俊獎勵站 v3 · 獨立節日限定卡面 ＋ 秘密心願許願箱 ＋ 10句秘密紙條 ＋ 搞怪蓋章通關
--              ＋ 情侶今日電量 ＋ 後台悄悄指定下次必中（扭蛋／刮刮卡）
-- 資料庫隔離：沿用 hr_* 前綴，全部啟用 RLS（經 service_role Netlify Functions 讀寫）
-- =============================================================================

-- 1. 兌換券新增「獨立節日限定卡面」永久欄位（只在抽中／送出當刻寫入，日後切換主題絕不影響舊券與日常券）
alter table public.hr_gacha_vouchers
  add column if not exists fest_tag text not null default '' check (char_length(fest_tag) <= 32),
  add column if not exists fest_theme text not null default '' check (fest_theme in ('', 'rose', 'gold', 'ice', 'xmas'));

-- 2. 俊俊秘密心願許願箱（不限數量；adopted_note／adopted_targets 只供思思後台檢視，不對前台曝光）
create table if not exists public.hr_gacha_wishes (
  id bigint generated always as identity primary key,
  text text not null check (char_length(text) between 1 and 120),
  done boolean not null default false,
  adopted_note text not null default '' check (char_length(adopted_note) <= 120),
  adopted_targets jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_hr_gacha_wishes_done_created
  on public.hr_gacha_wishes (done, created_at desc);

alter table public.hr_gacha_wishes enable row level security;

-- 3. 初始化 v3 設定鍵值（若已存在則保留不覆蓋）
insert into public.hr_app_settings (key, value)
values
  (
    'gacha_secret_notes',
    '{"lastIdx":-1,"notes":["俊俊今日都好努力呀，思思永遠覺得你係滿分男朋友 💛","返工畫圖計數辛苦晒！見到你咁拼命，思思好為你驕傲 ✨","無論今日順唔順利，返到嚟都有思思做你嘅專屬充電站 🔋","偷偷話你知：俊俊做完 Gym 嘅時候特別靚仔 💪😜","記得飲啖水伸下懶腰呀，唔好成日對住個芒唔郁 💧","就算刮中紙條都唔算蝕㗎——因為呢張係思思親筆認證「最錫俊俊」證書 💌","今日准你喺思思面前撒嬌 5 分鐘，唔准客氣！🦁","唔使乜都自己硬撐，攰嗰陣隨時搵思思傾偈同攬攬 🫂","俊俊係世界上最可靠嘅大獅子，思思有你喺身邊好安心 🌸","特別彩蛋：見到呢句記得即刻同思思講「我愛你」，會有神秘微笑回饋 😊"]}'
  ),
  (
    'gacha_festival_theme',
    '{"active":false,"label":"🎂 生日限定","theme":"rose"}'
  ),
  (
    'gacha_stamp_gate',
    '{"active":true,"rate":50,"challenges":["望住思思深情對望 3 秒，再講一聲「多謝思思最錫我」😜","用撒嬌語氣讚思思 2 個優點先俾蓋章 💛","即刻送俾思思一個 10 秒充電大抱抱 🫂","擺一個最自信嘅 Gym 肌肉 Pose 俾思思認證 💪"]}'
  ),
  (
    'gacha_couple_mood',
    '{"harry":{"mood":"✨ 能量滿滿","updatedAt":""},"luna":{"mood":"🥺 掛住俊俊","updatedAt":""},"hugCount":0,"lastHugBy":"","lastHugAt":""}'
  ),
  (
    'gacha_rig_next',
    '{"gachaPrizeId":null,"scratchPoolId":null}'
  )
on conflict (key) do nothing;
