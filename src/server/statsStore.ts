import crypto from 'node:crypto';

export const SUPABASE_URL =
  process.env.SUPABASE_URL || 'https://jiytrtynlucsbbjpbybr.supabase.co';
export const SUPABASE_ANON_KEY =
  process.env.SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImppeXRydHlubHVjc2JianBieWJyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk0MDg4ODQsImV4cCI6MjEwNDk4NDg4NH0.BQQVZ8GghQqGIHPpUWx9n3VKc8Vqx0gQfDjYR2fEhDo';
export const MAX_GLOBAL_USERS = Number.parseInt(
  process.env.MAX_GLOBAL_USERS || '100',
  10
);

export interface RankDefinition {
  name: string;
  thresholdHours: number;
  colors: string[];
}

export const RANK_DEFINITIONS: RankDefinition[] = [
  { name: 'Echo', thresholdHours: 1, colors: ['#00F2FE', '#4FACFE'] },
  { name: 'Pulse', thresholdHours: 5, colors: ['#00FF87', '#60EFFF'] },
  { name: 'Bronze', thresholdHours: 10, colors: ['#CA7345', '#EAA17C'] },
  { name: 'Silver', thresholdHours: 20, colors: ['#BDC3C7', '#E5E9F0'] },
  { name: 'Gold', thresholdHours: 35, colors: ['#FFD700', '#FFA500'] },
  { name: 'Platinum', thresholdHours: 50, colors: ['#E5E9F0', '#B0C4DE'] },
  { name: 'Diamond', thresholdHours: 75, colors: ['#00F2FE', '#9B51E0'] },
  { name: 'Elite', thresholdHours: 100, colors: ['#8E2DE2', '#4A00E0'] },
  { name: 'Master', thresholdHours: 150, colors: ['#FF007F', '#FF5E62'] },
  { name: 'Legend', thresholdHours: 250, colors: ['#F12711', '#F5AF19'] },
  { name: 'Mythic', thresholdHours: 400, colors: ['#0575E6', '#00F260'] },
  { name: 'Immortal', thresholdHours: 600, colors: ['#1F1C2C', '#928DAB'] },
  { name: 'Cosmic', thresholdHours: 1000, colors: ['#1A1A2E', '#E94560'] },
  { name: 'Nova', thresholdHours: 1500, colors: ['#FF416C', '#FF4B2B'] },
  { name: 'Celestial', thresholdHours: 2500, colors: ['#7F00FF', '#E100FF'] },
  { name: 'Godlike', thresholdHours: 4000, colors: ['#FF007F', '#FFD700', '#00F2FE'] },
  { name: 'Universal', thresholdHours: 6000, colors: ['#00C6FF', '#0072FF'] },
  { name: 'Eternal', thresholdHours: 10000, colors: ['#8A2387', '#E94057', '#F27121'] },
];

export const DICEBEAR_STYLES = new Set([
  'adventurer',
  'avataaars',
  'big-ears',
  'bottts',
  'fun-emoji',
  'lorelei',
  'micah',
  'miniavs',
  'open-peeps',
  'personas',
  'pixel-art',
  'shapes',
]);

export interface StatsUser {
  id: string;
  name: string;
  email: string;
  profileUrl: string | null;
  totalListenMs: number;
  weeklyListenMs: number;
  lastUpdatedAt: number;
  rank: number;
}

export function getRankFromHours(hours: number): RankDefinition | null {
  let active: RankDefinition | null = null;
  for (const r of RANK_DEFINITIONS) {
    if (hours >= r.thresholdHours) active = r;
  }
  return active;
}

export function getNextRank(current: RankDefinition | null): RankDefinition | null {
  if (!current) return RANK_DEFINITIONS[0];
  const idx = RANK_DEFINITIONS.findIndex((r) => r.name === current.name);
  if (idx >= 0 && idx < RANK_DEFINITIONS.length - 1) {
    return RANK_DEFINITIONS[idx + 1];
  }
  return null;
}

export function formatHoursString(ms: number): string {
  const hours = ms / 3600000;
  if (hours >= 10) return `${Math.floor(hours)}h`;
  if (hours >= 1) return `${hours.toFixed(1)}h`;
  const mins = ms / 60000;
  return mins >= 1 ? `${Math.floor(mins)}m` : '0m';
}

export function getBadgeHtml(rank: RankDefinition | null, sizePx = 22): string {
  if (!rank) return '';
  const gradient = rank.colors.join(', ');
  const bgStyle =
    rank.colors.length > 2
      ? `linear-gradient(135deg, ${gradient})`
      : `linear-gradient(135deg, ${rank.colors[0]}, ${rank.colors[1]})`;
  return `<span class="rank-badge" style="width:${sizePx}px; height:${sizePx}px; background:${bgStyle}; display:inline-block; border-radius:50%; border:2px solid rgba(0,0,0,0.4); box-shadow:0 0 8px ${rank.colors[0]}88;" title="${rank.name}"></span>`;
}

export async function readStatsBoard(): Promise<{ users: StatsUser[]; updatedAt: number }> {
  try {
    const url = `${SUPABASE_URL}/rest/v1/user_stats?select=*&order=total_listen_ms.desc&limit=${MAX_GLOBAL_USERS}`;
    const res = await fetch(url, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        'Cache-Control': 'no-cache',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { users: [], updatedAt: 0 };
    const rows = (await res.json()) as any[];
    const normalized: StatsUser[] = [];
    for (const u of rows) {
      const uid = u.id || '';
      if (!uid || uid === '00000000-0000-0000-0000-000000000000') continue;
      let profileUrl: string | null = u.profile_url || null;
      if (profileUrl && (!profileUrl.trim() || profileUrl.toLowerCase() === 'null')) {
        profileUrl = null;
      }
      normalized.push({
        id: uid,
        name: u.name || 'BeatRiot Listener',
        email: u.email || '',
        profileUrl,
        totalListenMs: Number.parseInt(String(u.total_listen_ms || 0), 10) || 0,
        weeklyListenMs: Number.parseInt(String(u.weekly_listen_ms || 0), 10) || 0,
        lastUpdatedAt: Number.parseInt(String(u.last_updated_at || 0), 10) || 0,
        rank: 0,
      });
    }
    normalized.sort((a, b) => b.totalListenMs - a.totalListenMs);
    normalized.forEach((u, i) => {
      u.rank = i + 1;
    });
    return { users: normalized, updatedAt: Date.now() };
  } catch {
    return { users: [], updatedAt: 0 };
  }
}

export async function writeUserStat(
  userId: string,
  name: string,
  profileUrl: string | null = null,
  email: string | null = null,
  totalMs = 0,
  weeklyMs = 0
): Promise<boolean> {
  try {
    const payload: Record<string, unknown> = {
      id: userId,
      name,
      profile_url: profileUrl,
      total_listen_ms: totalMs,
      weekly_listen_ms: weeklyMs,
      last_updated_at: Date.now(),
    };
    if (email) payload.email = email;
    const res = await fetch(`${SUPABASE_URL}/rest/v1/user_stats?on_conflict=id`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function generateUuid(): string {
  return crypto.randomUUID();
}

export function renderProfileHtml(params: {
  userId: string;
  email: string;
  clientName: string;
  clientAvatar: string;
  isGuest: boolean;
  users: StatsUser[];
}): string {
  const { userId, email, clientName, clientAvatar, isGuest, users } = params;
  if (isGuest || !userId) {
    return `
      <div class="stats-profile-page">
        <div class="leaderboard-guest-card" style="text-align: center; padding: 50px 24px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 18px; margin: 30px auto; max-width: 520px; box-shadow: 0 12px 30px rgba(0,0,0,0.3);">
          <div style="width: 76px; height: 76px; border-radius: 50%; background: linear-gradient(135deg, rgba(30,215,96,0.2), rgba(0,242,254,0.2)); display: flex; align-items: center; justify-content: center; margin: 0 auto 20px; border: 1.5px solid rgba(30,215,96,0.4);">
            <i class="fas fa-lock" style="font-size: 32px; color: #1ed760;"></i>
          </div>
          <h3 style="font-size: 22px; font-weight: 700; margin-bottom: 12px; color: var(--text-primary, #ffffff);">Wajib Masuk Akun</h3>
          <p style="color: var(--text-secondary, #b3b3b3); font-size: 14px; line-height: 1.6; margin-bottom: 28px;">
            Statistik jam dengar, tier lencana musik, dan pencapaian tersimpan di akun Anda. Silakan hubungkan akun dengan scan QR dari aplikasi HP atau masuk akun Anda.
          </p>
          <div style="display: flex; gap: 14px; justify-content: center; flex-wrap: wrap;">
            <button class="stats-btn-primary" onclick="window.triggerLoginModal()" style="display: inline-flex; align-items: center; gap: 8px; padding: 12px 26px; border-radius: 25px; font-weight: 600; cursor: pointer;">
              <i class="fas fa-qrcode"></i> Scan QR dari HP / Masuk
            </button>
          </div>
        </div>
      </div>
    `;
  }

  const userObj = users.find(
    (u) => u.id === userId || (email && u.email && u.email.toLowerCase() === email.toLowerCase())
  );
  const name = userObj ? userObj.name : clientName;
  let profileUrl = userObj?.profileUrl || clientAvatar || '';
  if (profileUrl.toLowerCase() === 'null') profileUrl = '';
  const totalMs = userObj ? userObj.totalListenMs : 0;
  const weeklyMs = userObj ? userObj.weeklyListenMs : 0;
  const hours = totalMs / 3600000;
  const currentRank = getRankFromHours(hours);
  const nextRank = getNextRank(currentRank);

  let progress = 100;
  if (currentRank && nextRank) {
    progress =
      ((hours - currentRank.thresholdHours) /
        (nextRank.thresholdHours - currentRank.thresholdHours)) *
      100;
  } else if (!currentRank && nextRank) {
    progress = (hours / nextRank.thresholdHours) * 100;
  }

  const badgesHtml = RANK_DEFINITIONS.map((r) => {
    const unlocked = hours >= r.thresholdHours;
    const statusClass = unlocked ? 'unlocked' : 'locked';
    const badgeIcon = getBadgeHtml(r, 48);
    const lockIcon = !unlocked ? '<div class="badge-lock"><i class="fas fa-lock"></i></div>' : '';
    return `
      <div class="badge-card ${statusClass}">
        <div class="badge-badge-wrapper">
          ${badgeIcon}
          ${lockIcon}
        </div>
        <div class="badge-name">${r.name}</div>
        <div class="badge-hours">${r.thresholdHours}h</div>
      </div>
    `;
  }).join('');

  const progressBarHtml = nextRank
    ? `<div class="rank-progress-card">
        <div class="rank-progress-header">
          <span>Progress to ${nextRank.name}</span>
          <span>${progress.toFixed(0)}%</span>
        </div>
        <div class="rank-progress-bar">
          <div class="rank-progress-fill" style="width: ${Math.min(progress, 100).toFixed(1)}%; background: ${currentRank ? `linear-gradient(90deg, ${currentRank.colors.join(', ')})` : 'var(--accent)'};"></div>
        </div>
        <div class="rank-progress-footer">
          <span>${formatHoursString(totalMs)} listened</span>
          <span>${nextRank.thresholdHours}h needed</span>
        </div>
      </div>`
    : `<div class="rank-progress-card">
        <div class="rank-progress-header" style="justify-content: center;">
          <span style="color: #FFD700; font-weight: bold; letter-spacing: 1px;">MAXIMUM RANK ACHIEVED!</span>
        </div>
      </div>`;

  const hasImg = Boolean(profileUrl && profileUrl.trim() && profileUrl.toLowerCase() !== 'null');
  const firstLetter = name ? name[0].toUpperCase() : 'A';

  return `
    <div class="stats-profile-page">
      <div class="profile-header-card">
        <div class="profile-avatar-section">
          <img class="profile-avatar-large" src="${profileUrl}" alt="avatar" id="profileAvatarImg" style="display:${hasImg ? 'block' : 'none'};" onerror="this.style.display='none'; document.getElementById('profileAvatarPlaceholder').style.display='flex';">
          <div class="profile-avatar-large-css" id="profileAvatarPlaceholder" style="display:${hasImg ? 'none' : 'flex'};">${firstLetter}</div>
          <button class="avatar-edit-btn" onclick="window.showAvatarPicker()"><i class="fas fa-camera"></i></button>
        </div>
        <div class="profile-info">
          <div class="profile-name-row">
            <h2 id="profileDisplayName">${name}</h2>
            <button class="edit-name-btn" onclick="window.editProfileName()"><i class="fas fa-pen"></i></button>
          </div>
          <div class="profile-rank-row">
            ${currentRank ? getBadgeHtml(currentRank, 24) : ''}
            <span class="profile-rank-name">${currentRank ? currentRank.name : 'No tier reached'}</span>
          </div>
        </div>
      </div>
      <div class="stats-cards-row">
        <div class="stat-card">
          <div class="stat-value">${formatHoursString(totalMs)}</div>
          <div class="stat-label">Total Listen Time</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${currentRank ? currentRank.name : '--'}</div>
          <div class="stat-label">Current Tier</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${formatHoursString(weeklyMs)}</div>
          <div class="stat-label">This Week</div>
        </div>
      </div>
      ${progressBarHtml}
      <div class="badges-section">
        <h3>Achievement Tiers</h3>
        <div class="badges-grid">${badgesHtml}</div>
      </div>
    </div>
  `;
}

export function renderLeaderboardHtml(params: {
  userId: string;
  email: string;
  isGuest: boolean;
  users: StatsUser[];
}): string {
  const { userId, email, isGuest, users } = params;
  if (isGuest || !userId) {
    return `
      <div class="stats-leaderboard-page">
        <div class="leaderboard-header">
          <h2><i class="fas fa-trophy" style="color:#FFD700; margin-right:12px;"></i>Global Stats Leaderboard</h2>
        </div>
        <div class="leaderboard-guest-card" style="text-align: center; padding: 50px 24px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 18px; margin: 30px auto; max-width: 520px;">
          <h3 style="font-size: 22px; font-weight: 700; margin-bottom: 12px; color: var(--text-primary, #ffffff);">Wajib Masuk Akun</h3>
          <p style="color: var(--text-secondary, #b3b3b3); font-size: 14px; line-height: 1.6; margin-bottom: 28px;">
            Papan peringkat global menampilkan total waktu dengar dan tier semua pengguna BeatRiot. Silakan masuk terlebih dahulu.
          </p>
          <button class="stats-btn-primary" onclick="window.triggerLoginModal()" style="display: inline-flex; align-items: center; gap: 8px; padding: 12px 26px; border-radius: 25px; font-weight: 600; cursor: pointer;">
            <i class="fas fa-qrcode"></i> Scan QR dari HP / Masuk
          </button>
        </div>
      </div>
    `;
  }

  const topUser = users[0] || null;
  const myUser = users.find(
    (u) => u.id === userId || (email && u.email && u.email.toLowerCase() === email.toLowerCase())
  );

  const rowsHtml = users
    .map((u) => {
      const isMe = u.id === userId;
      const rank = getRankFromHours(u.totalListenMs / 3600000);
      const badgeImg = rank ? getBadgeHtml(rank, 20) : '';
      const firstLetter = u.name ? u.name[0].toUpperCase() : 'A';
      const avatarHtml = u.profileUrl
        ? `<div class="lb-avatar-container"><img class="lb-avatar" src="${u.profileUrl}" alt="" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';"><div class="lb-avatar-css" style="display:none;">${firstLetter}</div></div>`
        : `<div class="lb-avatar-container"><div class="lb-avatar-css" style="display: flex;">${firstLetter}</div></div>`;
      return `
        <div class="${isMe ? 'lb-row me' : 'lb-row'}">
          <div class="lb-rank">#${u.rank}</div>
          ${avatarHtml}
          <div class="lb-name-col">
            <span class="lb-name">${u.name}${isMe ? ' (You)' : ''}</span>
            ${badgeImg}
          </div>
          <div class="lb-hours">${formatHoursString(u.totalListenMs)}</div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="stats-leaderboard-page">
      <div class="leaderboard-header">
        <h2><i class="fas fa-trophy" style="color:#FFD700; margin-right:12px;"></i>Global Stats Leaderboard</h2>
        <button class="stats-btn-secondary" onclick="window.renderGlobalStats()"><i class="fas fa-sync-alt"></i> Refresh</button>
      </div>
      <div class="leaderboard-summary">
        <div class="stat-card">
          <div class="stat-value">${topUser ? topUser.name : '--'}</div>
          <div class="stat-label">Top Listener</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">#${myUser ? myUser.rank : '--'}</div>
          <div class="stat-label">Your Rank</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${users.length}</div>
          <div class="stat-label">Total Users</div>
        </div>
      </div>
      <div class="leaderboard-list">
        ${rowsHtml || '<p class="no-data">No listener stats available. Start listening!</p>'}
      </div>
    </div>
  `;
}
