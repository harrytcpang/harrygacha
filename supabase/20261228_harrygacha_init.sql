-- =============================================================================
-- 俊俊獎勵站 · harrygacha.netlify.app（思思出獎 → 俊俊抽獎版）
-- 資料庫隔離設計（共用同一個 Supabase Project）：
--   • 獨立隔離表 (hr_ 前綴)：扭蛋獎池、扭蛋幣、兌換券、秘密驚喜蛋、公告板、標籤、模板、推播訂閱、網站設定
--   • 自動互通表（與原獅子仔 App 共享）：brush_logs、food_items、food_log、food_catalog、shopping_list、couple_spots、important_dates、date_categories
-- 安全設計：全部新表啟用 RLS（禁止 anon 直接讀寫），統一經 Netlify Function (service_role) 存取
-- =============================================================================

-- 1. 俊俊專屬扭蛋獎池（由思思喺 admin.html 管理，4 級稀有度 + 自訂排序）
create table if not exists public.hr_gacha_prizes (
  id bigint generated always as identity primary key,
  title text not null check (char_length(title) between 1 and 80),
  emoji text not null default '🎁' check (char_length(emoji) between 1 and 16),
  rarity text not null default 'common' check (rarity in ('common', 'rare', 'epic', 'legendary')),
  weight integer not null default 12 check (weight between 1 and 100),
  sort_order integer not null default 0,
  description text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 2. 俊俊專屬扭蛋幣帳本
create table if not exists public.hr_gacha_coin_ledger (
  id bigint generated always as identity primary key,
  delta integer not null check (delta <> 0 and delta between -50 and 50),
  reason text not null check (char_length(reason) between 1 and 160),
  source_type text not null check (source_type in ('welcome', 'study', 'brush_streak', 'bonus', 'spin', 'adjust')),
  source_ref text,
  actor text not null default '俊俊',
  created_at timestamptz not null default now()
);

create unique index if not exists idx_hr_gacha_coin_ledger_source_ref_unique
  on public.hr_gacha_coin_ledger (source_type, source_ref)
  where source_ref is not null;

create index if not exists idx_hr_gacha_coin_ledger_created_desc
  on public.hr_gacha_coin_ledger (created_at desc);

-- 3. 俊俊電子兌換券（思思簽收！）
create table if not exists public.hr_gacha_vouchers (
  id bigint generated always as identity primary key,
  code text not null unique,
  prize_id bigint references public.hr_gacha_prizes(id) on delete set null,
  title text not null check (char_length(title) between 1 and 80),
  emoji text not null default '🎁',
  rarity text not null default 'common' check (rarity in ('common', 'rare', 'epic', 'legendary')),
  description text not null default '',
  note text not null default '',
  drawn_by text not null default '俊俊',
  drawn_at timestamptz not null default now(),
  redeemed_at timestamptz,
  redeemed_by text,
  stamp_style text check (stamp_style is null or stamp_style in ('round', 'rect', 'lion'))
);

create index if not exists idx_hr_gacha_vouchers_status_drawn
  on public.hr_gacha_vouchers (redeemed_at nulls first, drawn_at desc);

-- 4. 思思後台專屬「必中秘密驚喜蛋」（僅思思喺 admin.html 可見，俊俊下次抽獎必中！）
create table if not exists public.hr_gacha_secret_eggs (
  id bigint generated always as identity primary key,
  prize_id bigint references public.hr_gacha_prizes(id) on delete set null,
  title text not null check (char_length(title) between 1 and 80),
  emoji text not null default '💝' check (char_length(emoji) between 1 and 16),
  rarity text not null default 'legendary' check (rarity in ('common', 'rare', 'epic', 'legendary')),
  description text not null default '',
  note text not null default '',
  created_at timestamptz not null default now(),
  consumed_at timestamptz,
  voucher_id bigint references public.hr_gacha_vouchers(id) on delete set null
);

create index if not exists idx_hr_gacha_secret_eggs_queue
  on public.hr_gacha_secret_eggs (consumed_at nulls first, created_at asc);

-- 5. 獨立公告板（標籤、模板、公告）
create table if not exists public.hr_notice_tags (
  id bigint generated always as identity primary key,
  name text not null unique,
  color text not null default '#E85D75',
  auto_archive boolean not null default false,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.hr_notices (
  id bigint generated always as identity primary key,
  title text not null,
  body text not null,
  url text,
  pinned boolean not null default false,
  archived boolean not null default false,
  archived_at timestamptz,
  expires_at timestamptz,
  tag_id bigint references public.hr_notice_tags(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz
);

create index if not exists idx_hr_notices_live
  on public.hr_notices (archived, pinned desc, created_at desc);

create table if not exists public.hr_notice_templates (
  id bigint generated always as identity primary key,
  name text not null unique,
  title text not null default '',
  body text not null default '',
  url text,
  tag_id bigint references public.hr_notice_tags(id) on delete set null,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);

-- 6. 獨立推播訂閱表 & 獨立網站設定表
create table if not exists public.hr_push_subscriptions (
  id bigint generated always as identity primary key,
  name text,
  endpoint text not null unique,
  subscription jsonb not null,
  device text,
  notify_prefs jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.hr_app_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

-- 啟用所有新表 RLS
alter table public.hr_gacha_prizes enable row level security;
alter table public.hr_gacha_coin_ledger enable row level security;
alter table public.hr_gacha_vouchers enable row level security;
alter table public.hr_gacha_secret_eggs enable row level security;
alter table public.hr_notice_tags enable row level security;
alter table public.hr_notices enable row level security;
alter table public.hr_notice_templates enable row level security;
alter table public.hr_push_subscriptions enable row level security;
alter table public.hr_app_settings enable row level security;

-- 預設 12 款「思思寵俊俊」4 級獎池（僅獎池為空時寫入一次，思思日後可喺 admin.html 任改！）
insert into public.hr_gacha_prizes (title, emoji, rarity, weight, sort_order, description)
select v.title, v.emoji, v.rarity, v.weight, v.sort_order, v.description
from (
  values
    ('思思溫柔按肩頸 15 分鐘', '💆', 'common', 18, 1, '返工畫圖計數膊頭硬晒？即刻召喚思思人肉按摩師！'),
    ('思思請飲咖啡／手搖一杯', '🧋', 'common', 18, 2, '凍美式、拿鐵定珍珠奶茶都得，由思思請客～'),
    ('今晚食乜由俊俊全權話事', '🍜', 'common', 16, 3, '思思零異議全力配合，你想食邊間就去邊間！'),
    ('思思買俊俊最愛宵夜／甜品', '🍰', 'common', 16, 4, '夜晚肚餓想食嘢？思思專程買返嚟俾你嘆～'),
    ('打機／睇波零投訴券（2 小時）', '🎮', 'common', 14, 5, '專心享受 2 小時 Me Time，思思全程乖乖唔催你！'),
    ('免洗碗／免做家務一次券', '🧼', 'rare', 11, 6, '今日家務交晒俾思思處理，俊俊舒舒服服休息！'),
    ('思思手寫心意小情書一張', '💌', 'rare', 10, 7, '思思親筆寫一張專屬讚美同鼓勵情書俾你收藏～'),
    ('戲院睇戲：俊俊揀戲夜', '🎬', 'rare', 10, 8, '戲碼由俊俊話事，思思仲包埋爆谷同飲品！'),
    ('思思愛心下廚／特製便當一次', '🍳', 'epic', 6, 9, '紫色史詩獎！思思親自落廚煮你點名想食嘅餸～'),
    ('$300 俊俊心水小物／基金券', '🛍️', 'epic', 5, 10, '紫色史詩獎！買模型、Gadget 定波鞋基金都可以用！'),
    ('思思請食一餐俊俊心水大餐！', '🍽️', 'legendary', 3, 11, '👑 傳說大獎！任俊俊指定一間心水餐廳由思思請客慶祝！'),
    ('週末一日俊俊全權話事拍拖日！', '🎡', 'legendary', 2, 12, '👑 傳說大獎！行程、餐廳、活動全由俊俊做主，思思全力配合！')
) as v(title, emoji, rarity, weight, sort_order, description)
where not exists (select 1 from public.hr_gacha_prizes limit 1);

-- 思思開張見面禮：自動送 2 粒扭蛋幣俾俊俊試扭（防重複寫入）
insert into public.hr_gacha_coin_ledger (delta, reason, source_type, source_ref, actor)
values (2, '🎉 思思開張見面禮！先送 2 粒俾俊俊試扭～', 'welcome', 'hr_init_welcome_2', '思思')
on conflict (source_type, source_ref) where source_ref is not null do nothing;

-- 預設刷牙計時器總秒數（120 秒）
insert into public.hr_app_settings (key, value)
values ('brush_timer_sec', '120')
on conflict (key) do nothing;
