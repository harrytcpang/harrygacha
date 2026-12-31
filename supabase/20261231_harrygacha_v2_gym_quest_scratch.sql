-- =============================================================================
-- 俊俊獎勵站 v2 · 特別懸賞（3換1）＋ 真刮刮卡 ＋ 雙人做 Gym 挑戰
-- 資料庫隔離：沿用 hr_* 前綴，全部啟用 RLS（經 service_role Netlify Functions 讀寫）
-- =============================================================================

-- 1. 思思特別懸賞（純思思驗收制・不定期 Pop-up・可限時）
create table if not exists public.hr_gacha_quests (
  id bigint generated always as identity primary key,
  emoji text not null default '🌟' check (char_length(emoji) between 1 and 16),
  title text not null check (char_length(title) between 1 and 100),
  description text not null default '' check (char_length(description) <= 400),
  expires_at timestamptz,
  status text not null default 'open' check (status in ('open', 'submitted', 'approved', 'rejected', 'expired')),
  submission_note text not null default '' check (char_length(submission_note) <= 240),
  submitted_at timestamptz,
  review_note text not null default '' check (char_length(review_note) <= 240),
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_hr_gacha_quests_status_created
  on public.hr_gacha_quests (status, created_at desc);

-- 2. 思思幸運刮刮卡內容庫（後台可自由增刪改、調權重、開關）
create table if not exists public.hr_gacha_scratch_pool (
  id bigint generated always as identity primary key,
  emoji text not null default '🎁' check (char_length(emoji) between 1 and 16),
  title text not null check (char_length(title) between 1 and 80),
  description text not null default '' check (char_length(description) <= 240),
  reward_type text not null default 'voucher'
    check (reward_type in ('egg', 'buff_rare_plus', 'buff_pity_2', 'voucher', 'note', 'mystery_high')),
  reward_value integer not null default 1 check (reward_value between 0 and 10),
  weight integer not null default 12 check (weight between 1 and 100),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 3. 刮刮卡抽取＆開刮紀錄（抽定即安全落庫，防中途斷線吞卡）
create table if not exists public.hr_gacha_scratch_logs (
  id bigint generated always as identity primary key,
  pool_id bigint references public.hr_gacha_scratch_pool(id) on delete set null,
  emoji text not null default '🎁',
  title text not null check (char_length(title) between 1 and 80),
  description text not null default '',
  reward_type text not null,
  reward_value integer not null default 0,
  voucher_id bigint references public.hr_gacha_vouchers(id) on delete set null,
  revealed_at timestamptz,
  actor text not null default '俊俊',
  created_at timestamptz not null default now()
);

create index if not exists idx_hr_gacha_scratch_logs_created
  on public.hr_gacha_scratch_logs (created_at desc);

create unique index if not exists idx_hr_gacha_scratch_logs_one_unrevealed
  on public.hr_gacha_scratch_logs ((1))
  where revealed_at is null;

-- 4. 雙人做 Gym 打卡紀錄（支援對向進度條＋雙色月曆＋補打過去日期）
create table if not exists public.hr_gym_logs (
  id bigint generated always as identity primary key,
  round_no integer not null default 1 check (round_no >= 1),
  person text not null check (person in ('思思', '俊俊')),
  gym_date date not null,
  workout text not null default '🏋️ 重訓' check (char_length(workout) between 1 and 40),
  note text not null default '' check (char_length(note) <= 160),
  created_at timestamptz not null default now()
);

create index if not exists idx_hr_gym_logs_round_person
  on public.hr_gym_logs (round_no, person);

create index if not exists idx_hr_gym_logs_date_desc
  on public.hr_gym_logs (gym_date desc, created_at desc);

-- 啟用所有新表 RLS
alter table public.hr_gacha_quests enable row level security;
alter table public.hr_gacha_scratch_pool enable row level security;
alter table public.hr_gacha_scratch_logs enable row level security;
alter table public.hr_gym_logs enable row level security;

-- 預設 10 款思思幸運刮刮卡內容（僅當表為空時寫入一次，日後思思可於後台任改）
insert into public.hr_gacha_scratch_pool (emoji, title, description, reward_type, reward_value, weight)
select v.emoji, v.title, v.description, v.reward_type, v.reward_value, v.weight
from (
  values
    ('⚡', '下次扭蛋升級 Buff', '下次單抽保底至少 🔵 稀有起跳！', 'buff_rare_plus', 1, 14),
    ('🔥', '保底加速卡 +2', '扭蛋紫金保底計數即時前進 2 步！', 'buff_pity_2', 2, 12),
    ('🥚', '幸運 +1 粒扭蛋', '即刻入帳 +1 粒 🥚 扭蛋！', 'egg', 1, 16),
    ('🥚✨', '歐氣暴擊 +2 粒扭蛋', '大爆發！直接送 +2 粒 🥚 扭蛋！', 'egg', 2, 6),
    ('🫂', '思思 30 秒充電抱抱券', '隨時出示，思思即刻送一個暖笠笠大抱抱！', 'voucher', 1, 15),
    ('💋', '思思肉麻讚美 3 句券', '思思當面認真講 3 句讚美（唔准笑場）！', 'voucher', 1, 12),
    ('🧋', '思思跑腿買飲品一次', '咖啡定手搖都得，召喚思思外賣員！', 'voucher', 1, 10),
    ('💆', '5 分鐘快速鬆膊頭券', '做完 Gym 膊頭痠？即刻搵思思幫你按！', 'voucher', 1, 10),
    ('💌', '思思秘密打氣紙條', '「俊俊一直都好努力，思思永遠覺得你係滿分男朋友 💛」', 'note', 0, 14),
    ('👑', '神秘高階兌換盲盒', '極稀有大獎！直接送出一張 🟣 史詩／👑 傳說兌換券！', 'mystery_high', 1, 3)
) as v(emoji, title, description, reward_type, reward_value, weight)
where not exists (select 1 from public.hr_gacha_scratch_pool limit 1);

-- 初始化設定值（若不存在先寫入，唔覆蓋已有數據）
insert into public.hr_app_settings (key, value)
values
  ('gacha_quest_meta', '{"stamps":0,"rewardMode":"choice","totalApproved":0}'),
  ('gacha_scratch_balance', '{"cards":1,"buffs":[]}'),
  ('gacha_gym_state', '{"round":1,"prizeTitle":"🥩 雙人慶功燒肉大餐","totalTarget":10,"mode":"split","claimedRound":0,"hall":[]}')
on conflict (key) do nothing;
