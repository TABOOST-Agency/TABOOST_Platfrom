// Creator Dashboard - Personal Analytics
// Tracks creators by Creator ID (internal), displays by username

let myData = null;
let allCreators = [];
let performanceChart = null;
let creatorMonths = {}; // Real month data from CSV column F
let creatorIdMap = {}; // Map creatorId to creator data
let historyPeriods = []; // Period labels for Earnings History rows (true index, pre-filter)
let historyRowsData = []; // Computed row data for Earnings History, indexed to match historyPeriods
let historyTrends = null; // Resolved creatorTrends[username] entry for the current creator, if found
let historyIndexOffset = 0; // Rows prepended ahead of the trends window (all-time override only)

// Full all-time diamond history for specific creators' dashboard chart, opt-in by username
// only. Everyone else keeps the standard 6-month windowed chart untouched.
const ALL_TIME_OVERRIDE_USERNAMES = ['skylerclarkk']; // her special rainbow/unicorn All-Time chart (owner, 2026-11-16); everyone else gets the Lifetime tab
let allTimeOverride = null;   // active all-time data for the current chart render (null = standard chart)
let allTimeData = null;       // loaded all-time data for this creator, if any
let allTimeActive = true;     // toggle: true = All-Time view, false = standard 6-month view
async function loadAllTimeOverride(username) {
    if (!username || !ALL_TIME_OVERRIDE_USERNAMES.includes(username.toLowerCase())) return null;
    try {
        const res = await fetch(`data/${username.toLowerCase()}-alltime.json?v=` + Date.now());
        if (!res.ok) return null;
        return await res.json();
    } catch (e) {
        console.error('Failed to load all-time override:', e);
        return null;
    }
}

async function initCreatorDashboard(user) {
    // --- Firestore-first PII lookup ---------------------------------------
    // If this creator's roster row has already been migrated to
    // creators/{cid} in Firestore, prefer it over the public CSV/JSON files
    // (which are being phased out as a PII source). Any failure here
    // (no cid, not migrated yet, denied/offline) falls through silently to
    // the original public-file path below — nothing here is allowed to throw.
    let firestoreCreator = null;
    const fsCreatorId = user.creatorId || user.id;
    if (fsCreatorId && window.__fs && window.__fs.db && window.__fs.doc && window.__fs.getDoc) {
        try {
            const fsSnap = await window.__fs.getDoc(window.__fs.doc(window.__fs.db, 'creators', String(fsCreatorId)));
            if (fsSnap.exists()) {
                firestoreCreator = fsSnap.data();
                console.log('DEBUG - Loaded creator from Firestore:', firestoreCreator.username || fsCreatorId);
            }
        } catch (e) {
            console.warn('DEBUG - Firestore creator read failed, falling back to public CSV:', e);
            firestoreCreator = null;
        }
    }

    if (firestoreCreator) {
        // Firestore path — the whole point of the migration is that a migrated
        // creator's browser NEVER fetches the public roster (data/current.csv),
        // which contains every other creator's PII. Scope allCreators/creatorIdMap
        // to just this one creator so downstream renders (rank %, agency average,
        // etc.) have a non-empty array to work with instead of hitting the network.
        allCreators = [firestoreCreator];
        creatorIdMap = { [String(fsCreatorId)]: firestoreCreator };
        console.log('DEBUG - Firestore path: skipping public roster fetch entirely');
    } else {
        await taboostData.loadFromCSV();
        allCreators = taboostData.getAllCreators();

        // Build Creator ID lookup map (internal tracking)
        // Creator ID is in the data (column B = Host)
        creatorIdMap = {};
        allCreators.forEach(c => {
            // Use creatorId if available, otherwise try to extract from data
            const cid = c.creatorId || c._creatorId || c.id;
            if (cid) {
                creatorIdMap[cid] = c;
            }
        });
    }

    // Load real month data (column F). On the Firestore path NEVER fetch the public
    // multi-creator file — branch on firestoreCreator presence, not field truthiness,
    // so a doc missing an embedded field still doesn't leak the roster.
    if (firestoreCreator) {
        creatorMonths[String(fsCreatorId)] = firestoreCreator.months ?? 0;
        console.log('DEBUG - Using embedded Firestore months for', fsCreatorId);
    } else {
        await loadCreatorMonths();
    }

    // Load Tier and Score badges (columns U and AF) — embedded on Firestore path only.
    if (firestoreCreator) {
        creatorBadges[String(fsCreatorId)] = firestoreCreator.badge || {};
        console.log('DEBUG - Using embedded Firestore badge for', fsCreatorId);
    } else {
        await loadCreatorBadges();
    }

    // Load real 6-month historical trends — embedded on Firestore path only.
    if (firestoreCreator) {
        creatorTrends = firestoreCreator.trends
            ? { [(firestoreCreator.username || fsCreatorId)]: firestoreCreator.trends }
            : {};
        console.log('DEBUG - Using embedded Firestore trends for', firestoreCreator.username || fsCreatorId);
    } else {
        await loadCreatorTrends();
    }

    // Load detailed rewards from rewards-history.csv — embedded on Firestore path only.
    if (firestoreCreator) {
        const embeddedUsername = (firestoreCreator.username || '').toLowerCase();
        detailedRewardsData = {
            [embeddedUsername]: (firestoreCreator.rewards || []).map(r => ({
                type: r.type || '',
                date: r.date || '',
                plus: (r.plus !== undefined && r.plus !== null) ? String(r.plus) : '',
                minus: (r.minus !== undefined && r.minus !== null) ? String(r.minus) : '',
                icon: getRewardIcon(r.type)
            }))
        };
        console.log('DEBUG - Using embedded Firestore rewards for', embeddedUsername);
    } else {
        detailedRewardsData = await loadDetailedRewards();
    }
    console.log('DEBUG - Detailed rewards loaded for', Object.keys(detailedRewardsData).length, 'creators');

    // Find my data - Firestore doc first, then by Creator ID, then fallback to username
    // In production, user.id would be the Creator ID from login
    let creatorId = user.creatorId || user.id;
    console.log('DEBUG - Looking for creatorId:', creatorId, 'user.name:', user.name);

    if (firestoreCreator) {
        myData = firestoreCreator;
        if (!myData.creatorId) myData.creatorId = creatorId;
        console.log('DEBUG - Found via Firestore:', myData.username, 'Score:', myData.score);
    } else if (creatorId && creatorIdMap[creatorId]) {
        myData = creatorIdMap[creatorId];
        console.log('DEBUG - Found by creatorId:', myData.username, 'Score:', myData.score);
    } else {
        // Fallback: try to match by username
        myData = allCreators.find(c => 
            c.username.toLowerCase() === user.name.toLowerCase().replace(/[@\s]/g, '')
        );
        
        // If still not found, check if this is a new Firebase user
        if (!myData) {
            console.warn('⚠️ CREATOR NOT FOUND in CSV:', user.name);
            console.warn('This may be a new Firebase user not yet in the system.');
            
            // Create minimal data object for new Firebase users
            // This allows them to see the dashboard even if full data isn't available
            myData = {
                username: user.name,
                name: user.name,
                email: user.email,
                creatorId: user.creatorId || 'FB_' + Date.now(),
                score: 0,
                diamonds: 0,
                diamondsGoal: 0,
                hours: 0,
                hoursGoal: 15,
                validLiveDays: 0,
                daysGoal: 7,
                tier: 1,
                tierGoal: 1000,
                tierStatus: '',
                growthPercent: 0,
                manager: 'Unassigned',
                m: 'Unassigned',
                _isNewUser: true  // Flag for UI handling
            };
            
            // Show welcome message for new users
            console.log('✅ Created minimal dashboard for new user:', user.name);
        }
        
        console.log('DEBUG - Found by fallback:', myData.username, 'Score:', myData.score, 'creatorId:', myData.creatorId);
    }
    
    // DEBUG: Log goal values
    console.log('DEBUG - Goals for', myData.username, ':', 
        'daysGoal=' + myData.daysGoal, 
        'hoursGoal=' + myData.hoursGoal, 
        'tierGoal=' + myData.tierGoal, 
        'diamondsGoal=' + myData.diamondsGoal,
        'diamonds=' + myData.diamonds
    );
    
    // Store creatorId for internal tracking (never displayed)
    myData._creatorId = myData.creatorId;
    
    // Show welcome banner for new Firebase users
    if (myData._isNewUser) {
        const welcomeBanner = document.getElementById('welcomeBanner');
        if (welcomeBanner) {
            welcomeBanner.innerHTML = `
                <div class="welcome-content">
                    <i class="fas fa-user-plus"></i>
                    <div>
                        <strong>Welcome to TABOOST!</strong>
                        <p>Your account is being set up. Full dashboard data will appear once your manager adds you to the roster.</p>
                    </div>
                </div>
            `;
            welcomeBanner.style.background = 'linear-gradient(135deg, #ff0044, #cc0033)';
        }
    }
    
    // All-time chart override — opt-in by username only (see loadAllTimeOverride).
    allTimeData = await loadAllTimeOverride(myData.username);
    allTimeOverride = allTimeActive ? allTimeData : null;

    try {
        console.log('DEBUG - Starting updateProfile');
        updateProfile(user);
        console.log('DEBUG - Starting updateStats');
        updateStats();
        console.log('DEBUG - Starting updateGoals');
        updateGoals();
        console.log('DEBUG - Starting updateRank');
        updateRank();
        console.log('DEBUG - Starting updateActivityStats');
        updateActivityStats();
        console.log('DEBUG - Starting updateScoreAndLevels');
        updateScoreAndLevels();
        console.log('DEBUG - Starting renderAgencyBenefits');
        renderAgencyBenefits(myData);
        console.log('DEBUG - Starting initPerformanceChart');
        initPerformanceChart();
        console.log('DEBUG - Starting updateAchievements');
        updateAchievements();
        console.log('DEBUG - Starting updateHistory');
        updateHistory();
        console.log('DEBUG - Starting updateAwards');
        updateAwards();
        console.log('DEBUG - Starting updateEventsCalendar');
        updateEventsCalendar();
    } catch (e) {
        console.error('ERROR in dashboard update:', e);
    }
    
    // Update footer manager
    const footerManagerName = myData.manager;
    const footerHasManager = footerManagerName && footerManagerName.trim() !== '' && footerManagerName !== 'Unassigned';
    document.getElementById('footerManager').textContent = footerHasManager ? footerManagerName : 'TABOOST Support';
    
    // Update last updated timestamp
    updateLastUpdated();
}

function updateLastUpdated() {
    let dateStr;
    
    // Check if we captured 'Apr 2' or '4/2' from the CSV header
    if (window.currentCsvDateCol) {
        const dMatch = window.currentCsvDateCol.match(/^(\d{1,2})\/(\d{1,2})$/);
        if (dMatch) {
            // It's M/D or MM/DD, let's format it as MMM D
            const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            const mIdx = parseInt(dMatch[1], 10) - 1;
            const day = dMatch[2];
            dateStr = `${months[mIdx]} ${day}`;
        } else {
            // It's likely already e.g. "Apr 2"
            dateStr = window.currentCsvDateCol.trim();
        }
    } else {
        const now = new Date();
        const yesterday = new Date(now);
        yesterday.setDate(yesterday.getDate() - 1);
        dateStr = yesterday.toLocaleDateString('en-US', { 
            month: 'short', 
            day: 'numeric',
            timeZone: 'America/Los_Angeles'
        });
    }

    document.getElementById('lastUpdatedTime').textContent = `${dateStr} at 4:00 PM PT`;
}

// Load real month data from CSV (column F - Month)
async function loadCreatorMonths() {
    try {
        const response = await fetch('data/creator_months.json');
        creatorMonths = await response.json();
    } catch (e) {
        console.error('Failed to load creator months:', e);
        creatorMonths = {};
    }
}

// Load Tier and Score data from CSV (columns U and AF)
let creatorBadges = {};
async function loadCreatorBadges() {
    try {
        const response = await fetch('data/creator_badges.json');
        creatorBadges = await response.json();
    } catch (e) {
        console.error('Failed to load creator badges:', e);
        creatorBadges = {};
    }
}

function formatNumber(num) {
    if (!num) return '0';
    if (num >= 1000000) return (Math.floor(num / 100000) / 10).toFixed(1) + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
    return num.toLocaleString();
}

function formatNumberPlain(num) {
    // Format without K/M suffix - for rewards
    if (!num) return '0';
    return parseInt(num).toLocaleString();
}

function formatUSD(diamonds) {
    const usd = (diamonds || 0) * 0.005;
    return '≈ $' + Math.round(usd).toLocaleString('en-US');
}

function updateProfile(user) {
    document.getElementById('creatorName').textContent = myData.username;
    document.getElementById('creatorAvatar').textContent = myData.username.charAt(0).toUpperCase();
    
    // Use REAL month data from CSV column F (creatorMonths)
    // Lookup by Creator ID (internal), not username
    const creatorId = myData.creatorId || myData._creatorId;
    const months = creatorMonths[creatorId] || parseInt(myData.month) || 0;
    
    // Format: "Member for X months" or "Member for X years Y months"
    const years = Math.floor(months / 12);
    const remainingMonths = months % 12;
    
    let memberText = '';
    if (years > 0 && remainingMonths > 0) {
        memberText = `Member for ${years} year${years > 1 ? 's' : ''} ${remainingMonths} month${remainingMonths > 1 ? 's' : ''}`;
    } else if (years > 0) {
        memberText = `Member for ${years} year${years > 1 ? 's' : ''}`;
    } else {
        memberText = `Member for ${months} month${months !== 1 ? 's' : ''}`;
    }
    
    document.getElementById('joinDate').textContent = memberText;
    
    // Get Tier and Score directly from myData (live data)
    const tier = (myData.tier !== undefined && myData.tier !== null && myData.tier !== '') ? myData.tier : '--';
    const score = myData.score || 0; // Use score directly from CSV (column AG)
    
    console.log('DEBUG - Profile Score:', score, 'Tier:', tier, 'Creator:', myData.username);
    
    // Manager pill with Discord link
    // If blank manager, show Discord support link instead
    const managerName = myData.manager;
    const hasManager = managerName && managerName.trim() !== '' && managerName !== 'Unassigned' && managerName.toLowerCase() !== 'n/a';
    
    // The sheet's Agent column can hold "MANAGER + AGENT" (e.g. "DYLAN + SKYLER"). The pill
    // DISPLAYS the full pairing exactly as the sheet shows it, but the contact link resolves
    // off the MANAGER only — the first name listed.
    const agentDisplay = (myData.agentFull && myData.agentFull.trim()) || managerName;
    const managerFirst = String(agentDisplay).split('+')[0].trim();

    // Contact link per manager. Discord DM for everyone except Marco, who stays on SMS.
    const managerDiscordLinks = {
        'dylan': 'https://discord.com/users/1423031551515430924',
        'levi': 'https://discord.com/users/463575386010157057',
        'genie': 'https://discord.com/users/1412694021310124072',
        'marco': 'sms:13235787155',  // Marco uses SMS
        // Add more managers here
    };
    
    // TABOOST Discord support link for creators without managers
    const supportDiscordLink = 'https://discord.gg/Akfwz536BW';
    
    const managerPill = document.getElementById('managerPill');
    const managerIcon = managerPill.querySelector('.fa-user-tie');
    
    if (hasManager) {
        // Has assigned manager
        document.getElementById('managerName').textContent = agentDisplay;
        const managerKey = managerFirst.toLowerCase();

        // Keyed on the manager (first name) only, so "DYLAN + SKYLER" routes to Dylan.
        let discordLink = managerDiscordLinks[managerKey];
        if (!discordLink) {
            const partial = Object.keys(managerDiscordLinks).find(k => managerKey.includes(k));
            if (partial) discordLink = managerDiscordLinks[partial];
        }

        if (discordLink) {
            managerPill.href = discordLink;
            managerPill.style.cursor = 'pointer';
            managerPill.style.opacity = '1';
            
            // Update icon based on link type
            if (discordLink.startsWith('sms:')) {
                managerPill.title = 'Text manager via SMS';
                managerIcon.className = 'fas fa-sms';
            } else if (discordLink.includes('discord')) {
                managerPill.title = 'Message manager on Discord';
                managerIcon.className = 'fab fa-discord';
            }
        } else {
            // Departed/unknown manager: route to TABOOST Discord support
            managerPill.href = supportDiscordLink;
            managerPill.style.cursor = 'pointer';
            managerPill.style.opacity = '1';
            managerPill.title = 'Join TABOOST Discord for support';
            managerIcon.className = 'fab fa-discord';
        }
    } else {
        // No manager assigned - show purple Discord badge
        document.getElementById('managerName').textContent = 'Discord';
        managerPill.href = supportDiscordLink;
        managerPill.style.cursor = 'pointer';
        managerPill.style.opacity = '1';
        managerPill.style.background = 'linear-gradient(135deg, #5865F2 0%, #4752C4 100%)';
        managerPill.style.color = '#fff';
        managerPill.title = 'Join TABOOST Discord for support';
        managerIcon.className = 'fab fa-discord';
    }
    
    // Badges - Level (0-5), Tier (col V), Score (col AG)
    // Level: -1=blank, 0=starter, 1-5=actual levels
    let levelDisplay = '--';
    if (myData.level === -1 || myData.level === '-1') {
        levelDisplay = '--';
    } else if (myData.level === 0 || myData.level === '0') {
        levelDisplay = '0';
    } else if (myData.level > 0) {
        levelDisplay = myData.level;
    }
    document.getElementById('creatorBadges').innerHTML = `
        <span class="badge badge-level">Level ${levelDisplay}</span>
        <span class="badge badge-tier">Tier ${tier}</span>
        <span class="badge badge-score">Score ${score}</span>
    `;
    
    // Welcome message based on performance
    const hour = new Date().getHours();
    let greeting = 'Good morning';
    if (hour >= 12) greeting = 'Good afternoon';
    if (hour >= 18) greeting = 'Good evening';
    
    // Use prorated pace comparison for welcome message
    let growth = 0;
    if (myData.diamonds && myData.diamondsLastMonth) {
        const _today = new Date();
        const _daysInMonth = new Date(_today.getFullYear(), _today.getMonth() + 1, 0).getDate();
        // Data pipeline reports through yesterday — today's activity isn't synced
        // yet, so prorate against completed days only, not the in-progress day.
        const _dayOfMonth = Math.max(0, _today.getDate() - 1);
        const _proratedTarget = myData.diamondsLastMonth * (_dayOfMonth / _daysInMonth);
        growth = _proratedTarget > 0 ? ((myData.diamonds - _proratedTarget) / _proratedTarget) * 100 : 0;
    }
    let message = 'Check out your latest earnings and goals.';
    if (growth > 20) message = '🚀 Amazing growth this month! Keep it up!';
    else if (growth < 0) message = 'You\'re behind last month\'s pace — let\'s get back on track!';
    else if ((myData.hours || 0) < 40) message = 'You\'re behind on hours. Time to stream!';
    
    document.getElementById('welcomeTitle').textContent = `${greeting}, ${myData.username}!`;
    document.getElementById('welcomeMessage').textContent = message;
}

function getTier(diamonds) {
    if (diamonds >= 2000000) return 'Platinum';
    if (diamonds >= 1000000) return 'Gold';
    if (diamonds >= 500000) return 'Silver';
    return 'Bronze';
}

function updateStats() {
    // Current diamonds
    console.log('DEBUG - myData:', myData);
    console.log('DEBUG - Diamonds:', myData.diamonds, 'Raw:', myData._diamondsRaw);
    console.log('DEBUG - Level:', myData.level, 'Raw:', myData._levelRaw);
    document.getElementById('currentDiamonds').textContent = formatNumber(myData.diamonds) + ' 💎';
    // Use real dollar value from estRev (column AN), fallback to rewardsMonth
    const realDollarValue = myData.estRev || parseFloat(myData.rewardsMonth?.toString().replace(/[$,]/g, '')) || 0;
    document.getElementById('currentUSD').textContent = '≈ $' + Math.round(realDollarValue).toLocaleString('en-US');
    
    // Growth trend - compare current diamonds to prorated last month target
    // (where they'd be at this point in the month if they matched last month's pace)
    let growth = 0;
    if (myData.diamonds && myData.diamondsLastMonth) {
        const today = new Date();
        const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
        // Data pipeline reports through yesterday — today's activity isn't synced
        // yet, so prorate against completed days only, not the in-progress day.
        const dayOfMonth = Math.max(0, today.getDate() - 1);
        const proratedTarget = myData.diamondsLastMonth * (dayOfMonth / daysInMonth);
        growth = proratedTarget > 0 ? ((myData.diamonds - proratedTarget) / proratedTarget) * 100 : 0;
    }

    const trendEl = document.getElementById('diamondTrend');
    trendEl.innerHTML = `
        <span class="trend-indicator ${growth >= 0 ? 'up' : 'down'}">
            <i class="fas fa-arrow-${growth >= 0 ? 'up' : 'down'}"></i>
            ${Math.abs(growth).toFixed(1)}% vs last month pace
        </span>
    `;
    
    // Rewards + the Agency Cash Bonus CLAIM flow now render inside the Agency Benefits
    // box (top-right card) — handled by renderAgencyBenefits() from the same myData fields.
}

// ============================================================
// AGENCY CASH BONUS — CLAIM FLOW (US)
// Opens once the data's "Last Updated" date is the last day of the month just ended, and
// runs through the 5th (Marco, 2026-12-01: on the 1st the data was still dated 11/29 and
// creators were claiming a figure that wasn't final). Never before the month is over. Then the
// "Current Rewards Available" box becomes a "CASHBACK EARNED" claim card showing
// column AO "Bonus". Claiming writes a create-only Firestore doc
// cashbackClaims/{uid}_{YYYY-MM} and fires a fire-and-forget email to
// info@taboost.me via an Apps Script web app. From the 6th through the
// second-to-last day it shows column AP "LM Bonus" with no claim button
// (unclaimed bonuses get zeroed in that column by the sheet). The last day of the month is
// just another closed day: the month isn't over and its figure isn't final yet.
// ============================================================
const CASHBACK_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbwBvwG6c9gomANeR3UhdqYA7u-USn3JD5mxksNSbeJ73sTBSQ7wcBWNwd0WIBIQm7Na2w/exec';
const CASHBACK_WEBHOOK_SECRET = 'acc3b343-ea30-459e-9123-da3d3f600ca5'; // client secret is public (like Shop's) — email is notify-only, verify before paying
const CASHBACK_WINDOW_DAYS = 5;     // claim deadline: the 5th (opens once the data is dated the last day of the month just ended)
// TEMP rollout: treat every day THROUGH this date as if it were inside the claim window, so the
// box shows now for the first-launch demo. Auto-reverts to the strict window the day after. '' = off.
const CASHBACK_FORCE_WINDOW_UNTIL = ''; // OFF → strict 1st→5th only (no launch grace period)

// Resolve a creator's bonus for a given month ('YYYY-MM') from the live snapshot columns.
// The only place the current/just-closed month's bonus exists is current.csv:
//   • "Bonus" (myData.bonus)   = the snapshot month's own accrual  → use when month == snapshotMonth
//   • "LM Bonus" (myData.lmBonus) = the prior month's SETTLED bonus → use for the month before the snapshot
// Returns a number (0 if this month isn't one the snapshot can speak to, or the value is blank).
// Used by BOTH the CLAIM card and Earnings History so the two always agree.
// "Aug 2026" -> "2026-08". Returns '' if it can't parse.
function monthLabelToKey(label) {
    if (!label) return '';
    const names = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
    const m = String(label).trim().match(/^([A-Za-z]{3})[A-Za-z]*\s+(\d{4})$/);
    if (!m) return '';
    const mi = names.indexOf(m[1].toLowerCase());
    if (mi < 0) return '';
    return m[2] + '-' + String(mi + 1).padStart(2, '0');
}

function resolveMonthBonus(monthYYYYMM, cData) {
    if (!cData || !monthYYYYMM) return 0;
    const snap = cData.snapshotMonth; // 'YYYY-MM' of the live data snapshot
    let raw = null;
    if (snap && monthYYYYMM === snap) {
        raw = cData.bonus;          // that month's own column
    } else if (snap) {
        // month immediately before the snapshot month → the settled LM Bonus column
        const [sy, sm] = snap.split('-').map(Number);
        const prev = new Date(sy, sm - 2, 1); // sm-1 is snapshot month index; -1 again = prior month
        const prevKey = prev.getFullYear() + '-' + String(prev.getMonth() + 1).padStart(2, '0');
        if (monthYYYYMM === prevKey) raw = cData.lmBonus;
    }
    if (raw === null) return 0; // not a month this snapshot carries a bonus for
    return parseFloat((raw || '').toString().replace(/[$,]/g, '')) || 0;
}

// Is the cash bonus claim open? Pure function of today's date and the data's "Last Updated"
// date (snapshotDate, 'YYYY-MM-DD', from the date column of data/current.csv).
//   • Data dated BEFORE the last day of the previous month (or unreadable) → closed. The month's
//     final numbers haven't been uploaded, so nothing is claimable yet. awaitingFinal is true
//     during the 1st→5th so the box can say "opens once final numbers are in".
//   • Data dated the last day of the previous month → open, whatever the calendar day (covers
//     a late upload and Marco's month-end hold).
//   • Data already rolled into the new month → open through the 5th, closed after.
function cashbackWindowState(now, snapshotDate) {
    const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const prevMonthEndISO = iso(new Date(now.getFullYear(), now.getMonth(), 0)); // day 0 = last day of prev month
    const withinDays = now.getDate() <= CASHBACK_WINDOW_DAYS;
    const snap = /^\d{4}-\d{2}-\d{2}$/.test(snapshotDate || '') ? snapshotDate : '';
    if (!snap || snap < prevMonthEndISO) return { inWindow: false, awaitingFinal: withinDays };
    if (snap === prevMonthEndISO) return { inWindow: true, awaitingFinal: false };
    return { inWindow: withinDays, awaitingFinal: false };
}

function applyCashbackState(myData) {
    window.__bonusHasBonus = false;  // BONUS tab appears only when there's a bonus amount to show
    window.__bonusClaimLive = false; // claim actionable now (1st → 5th) → tab dot + default-to-BONUS
    try {
        if (!myData) return;
        const preview = new URLSearchParams(location.search).get('cashbackPreview'); // debug: force state, no Firestore

        const now = new Date();
        const day = now.getDate();

        // [RULE] The claim keys off the data's "Last Updated" date, not the calendar alone.
        // It opens only once the live data is dated the LAST DAY OF THE PREVIOUS MONTH (or
        // later). Until that upload lands the month's figure isn't final, so on the 1st with
        // data still dated e.g. 11/29 there is NO claim button. See cashbackWindowState().
        const win = cashbackWindowState(now, myData.snapshotDate);
        let inWindow = win.inWindow;
        let awaitingFinal = win.awaitingFinal;
        if (CASHBACK_FORCE_WINDOW_UNTIL) { // TEMP rollout: pretend it's the claim window through the set date
            const todayISO = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
            if (todayISO <= CASHBACK_FORCE_WINDOW_UNTIL) inWindow = true;
        }
        if (inWindow) awaitingFinal = false;
        if (preview !== null) { inWindow = true; awaitingFinal = false; } // ?cashbackPreview — force the window

        // The qualifying month is always the month that has already ended (the prior month), so
        // one claim doc covers the whole window and a month can never be claimed while it's running.
        const qm = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const qualMonth = qm.getFullYear() + '-' + String(qm.getMonth() + 1).padStart(2, '0');

        // WHICH COLUMN HOLDS THE CLAIMABLE FIGURE TODAY — read this before changing it:
        //   • Column AP "LM Bonus" (myData.lmBonus) is LAST month's SETTLED bonus. It is the
        //     claimable number and it holds still all month. This is what days 1–5 must read.
        //   • Column AO "Bonus" (myData.bonus) is the CURRENT month's LIVE accrual. It climbs
        //     with every daily sync and resets toward $0 the moment the sheet rolls to a new
        //     month. It is only trustworthy on the last day of the month, when the month it is
        //     accruing for is the month that just ended and AP has not rolled over yet — that
        //     is the month-end display Marco leaves up.
        // Reading AO during days 1–5 is exactly what made the BONUS tab disappear in August:
        // the sheet rolled, AO went to $0, and the tab vanished mid-claim-window.
        // Marco's sheet already applies the Score-70+/tier qualification, so the dashboard only
        // needs: is the amount > $0?
        // Pick the column that actually holds the QUALIFYING month's bonus, keyed off the
        // data snapshot's month (myData.snapshotMonth) — robust to a stale snapshot that
        // predates the month rollover, which is what made this show a month-old figure:
        //   • snapshot month == qualifying month  → "Bonus" (that month's accrual, near-final)
        //   • snapshot rolled to a later month     → "LM Bonus" (qualifying month now settled)
        // Falls back to the day-of-month heuristic when snapshotMonth is unavailable.
        let bonusAmount;
        if (myData.snapshotMonth) {
            // Snapshot-aware: resolveMonthBonus picks Bonus vs LM Bonus for the qualifying month.
            bonusAmount = resolveMonthBonus(qualMonth, myData);
        } else {
            // No snapshot date available → fall back to the day-of-month heuristic.
            const rawAmount = myData.lmBonus;
            bonusAmount = parseFloat((rawAmount || '').toString().replace(/[$,]/g, '')) || 0;
        }

        // ?cashbackPreview=1234 — inject a synthetic amount when there's no real one
        if (preview !== null && bonusAmount <= 0) bonusAmount = parseFloat(preview) || 500;

        const hasBonus = bonusAmount > 0; // is there a bonus amount to show at all?
        window.__bonusHasBonus = hasBonus;              // forces the BONUS tab open in-window (any score)
        window.__bonusClaimLive = hasBonus && inWindow; // claim actionable → dot + default-to-BONUS
        window.__bonusInWindow = inWindow;              // read by the tab strip's force-open rule

        // Always render the pane, even at $0 — a 70+ creator gets the BONUS tab on score alone,
        // so the pane has to say something rather than show a stale figure from a previous render.
        const creatorName = myData.username || myData.name || 'Creator';
        // Treat an admin/test preview as a preview too — no Firestore write, email marked [TEST].
        const isPreviewRender = preview !== null || window.__adminPreviewActive === true;
        renderCashbackBox(bonusAmount, qualMonth, creatorName, isPreviewRender, inWindow, awaitingFinal);
    } catch (e) {
        console.warn('cashback state error:', e);
    }
}

function cashbackClaimBtnHTML() {
    return `<button id="cashbackClaimBtn" style="margin-top:8px;background:linear-gradient(135deg,#00ff88,#00cc6a);color:#0a0a0a;font-weight:800;font-size:14px;letter-spacing:0.3px;border:none;border-radius:10px;padding:10px 20px;cursor:pointer;box-shadow:0 0 18px rgba(0,255,136,0.45);transition:transform 0.15s;">CLAIM BONUS</button>`;
}
function cashbackClaimedHTML(data) {
    let when = '';
    try {
        const d = data && data.claimedAt && data.claimedAt.toDate ? data.claimedAt.toDate() : null;
        if (d) when = ' on ' + (d.getMonth() + 1) + '/' + d.getDate();
    } catch (e) {}
    return `<span style="display:inline-flex;align-items:center;gap:6px;color:#00ff88;font-weight:700;font-size:13px;"><i class="fas fa-check-circle"></i> Claimed${when}</span>`;
}

// Out-of-window + unclaimed → the deadline has passed (the in-window branch never calls this).
// 1st→5th but the month-end data isn't uploaded yet → not claimable until it is.
function cashbackAwaitingFinalHTML(qualMonth) {
    const names = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    const m = names[parseInt(String(qualMonth).split('-')[1], 10) - 1] || 'last month';
    return `<span style="color:#888;font-size:12px;">Claim opens once ${m}'s final numbers are in</span>`;
}

function cashbackWindowNoteHTML() {
    return `<span style="color:#888;font-size:12px;">Claim window closed</span>`;
}

// Score 70+ but nothing earned last month → the tab exists on score alone, so say so plainly.
function cashbackNoBonusHTML() {
    return `<span style="color:#888;font-size:12px;">No cash bonus earned last month</span>`;
}

function renderCashbackBox(amount, qualMonth, creatorName, isPreview, inWindow, awaitingFinal) {
    // BONUS pane = the claim box: the bonus amount (AP "LM Bonus", except on the last day of
    // the month when AO "Bonus" is the settled figure) + claim/claimed state.
    const label = document.getElementById('ab_bonusClaimLabel'); // legacy; label now lives in shared #ab_activeLabel
    const value = document.getElementById('ab_bonusClaimValue');
    const footer = document.getElementById('ab_bonusClaimFooter');
    if (!value || !footer) return;

    if (label) label.innerHTML = 'CASHBACK EARNED <button class="tt-btn" onclick="openTooltip(\'cashback\')" aria-label="About the Cash Back Bonus"><i class="fas fa-question" style="font-size:9px;"></i></button>';
    value.textContent = '$' + Math.round(amount).toLocaleString('en-US');

    // Unclaimed: CLAIM button during the 1st→5th window, else a "window closed" note.
    const showUnclaimed = () => {
        if (!inWindow) { footer.innerHTML = awaitingFinal ? cashbackAwaitingFinalHTML(qualMonth) : cashbackWindowNoteHTML(); return; }
        footer.innerHTML = cashbackClaimBtnHTML();
        const btn = document.getElementById('cashbackClaimBtn');
        if (btn) btn.onclick = () => handleCashbackClaim(amount, qualMonth, creatorName, isPreview);
    };

    // $0 → nothing to claim and no Firestore doc to look up. Never offer a CLAIM button here.
    if (!(amount > 0)) { footer.innerHTML = cashbackNoBonusHTML(); return; }

    // In preview there is no uid, so real claim state is unknowable AND a claim cannot be
    // recorded. Never render a working CLAIM button here: clicking it wrote nothing but
    // still rendered "Claimed", so a creator whose browser held a preview session could
    // believe they had claimed their bonus when no record existed. It also fired a real
    // webhook email to Marco with an attacker-controllable creator name.
    if (isPreview) {
        footer.innerHTML = `<span style="display:block;margin-top:6px;font-size:11px;color:#8b9099;">`
            + `Preview only — claim state hidden and claiming is disabled</span>`;
        return;
    }

    const fs = window.__fs;
    if (!fs || !fs.uid || !fs.getDoc) { showUnclaimed(); return; }

    // Real mode: "Claimed on [date]" if already claimed this month, else the unclaimed footer.
    const claimId = fs.uid + '_' + qualMonth;
    fs.getDoc(fs.doc(fs.db, 'cashbackClaims', claimId))
        .then(snap => { if (snap && snap.exists()) footer.innerHTML = cashbackClaimedHTML(snap.data()); else showUnclaimed(); })
        .catch(() => showUnclaimed());
}

async function handleCashbackClaim(amount, qualMonth, creatorName, isPreview) {
    const btn = document.getElementById('cashbackClaimBtn');
    const footer = document.getElementById('ab_bonusClaimFooter');
    if (btn) { btn.disabled = true; btn.textContent = 'Claiming…'; }

    // Fire-and-forget email to Marco. Sent FIRST and independently of the Firestore write —
    // it used to run after the write, so a rules/permission failure silently killed the
    // notification too and there was no way to tell the two failures apart. Preview claims
    // also email (so it's testable) but are marked [TEST] and write NO Firestore record.
    // text/plain avoids an Apps Script CORS preflight.
    if (CASHBACK_WEBHOOK_URL) {
        fetch(CASHBACK_WEBHOOK_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ secret: CASHBACK_WEBHOOK_SECRET, creatorName: (isPreview ? '[TEST] ' : '') + creatorName, amount: amount, month: qualMonth })
        }).catch(e => console.warn('cashback email failed:', e));
    }

    try {
        const fs = window.__fs;
        if (!isPreview && fs && fs.uid && fs.setDoc) {
            const claimId = fs.uid + '_' + qualMonth;
            await fs.setDoc(fs.doc(fs.db, 'cashbackClaims', claimId), {
                uid: fs.uid,
                creatorName: creatorName,
                month: qualMonth,
                claimedAt: fs.serverTimestamp()
            });
        }
        if (footer) footer.innerHTML = cashbackClaimedHTML({});
    } catch (e) {
        console.warn('cashback claim failed:', e);
        if (footer) footer.innerHTML = `<span style="color:#ff5577;font-size:12px;display:block;margin-bottom:6px;">Could not record claim — try again.</span>` + cashbackClaimBtnHTML();
        const rbtn = document.getElementById('cashbackClaimBtn');
        if (rbtn) rbtn.onclick = () => handleCashbackClaim(amount, qualMonth, creatorName, isPreview);
    }
}

// ============================================================
// AGENCY BENEFITS BOX — occupies the top-right stat-card slot (replaced the old
// rewards card). Score-gated tabs; own ab_* IDs. Always visible so the slot is
// never empty: REWARDS at 30+ (and as the sub-30 fallback), +BONUS at 70+, +BOOST at
// 90+ (rank boosts available, Column AM "Unis"). The BONUS tab additionally forces
// itself open for ANY score during the claim window when there's an amount to claim.
// My Revenue Streams stays separate/untouched.
// ============================================================
function renderAgencyBenefits(myData) {
    const section = document.getElementById('benefitsSection');
    const tabsEl = document.getElementById('benefitsTabs');
    if (!section || !tabsEl) return;

    const score = parseInt(myData && myData.score) || 0;
    section.style.display = 'block'; // always shown — this box IS the top-right card

    // REWARDS pane — same math as the old rewards card, written to this box's own elements
    const currentAvailable = parseInt((myData.unlocked || '0').toString().replace(/,/g, '')) || 0;
    const totalEarned = myData.earned || 0;
    const totalUsed = totalEarned - currentAvailable;
    const rv = document.getElementById('ab_rewardsValue');
    const rb = document.getElementById('ab_rewardsBreakdown');
    if (rv) rv.textContent = currentAvailable < 0
        ? '-' + formatNumberPlain(Math.abs(currentAvailable))
        : formatNumberPlain(currentAvailable);
    if (rb) rb.innerHTML = `<span>Total Earned: ${formatNumberPlain(totalEarned)} | Used: ${formatNumberPlain(totalUsed)}</span>`;

    // BONUS pane is the cashback claim box — populated by applyCashbackState() below,
    // and only shown as a tab when there's a non-zero bonus amount for today's date.

    // BOOST pane — rank boosts available (Column AM "Unis")
    const boostEl = document.getElementById('ab_boostValue');
    if (boostEl) boostEl.textContent = (parseInt(myData.unis) || 0).toLocaleString('en-US');

    // Cashback claim (last-day→5th rule): may flip the BONUS pane to the claim view + set the dot flag
    applyCashbackState(myData);

    // Build the tab strip — SCORE-GATED (Marco's rule): 30+ REWARDS · 70+ BONUS · 90+ BOOST.
    // Override: during the claim window (1st → 5th) the BONUS tab opens no matter what the
    // score is, as long as there's an amount to claim — a creator who earned the bonus last month
    // but has since dropped below 70 must still be able to claim it.
    // REWARDS is also the sub-30 fallback so the card is never left empty (it shows 0).
    const tabs = [{ key: 'rewards', label: 'REWARDS' }];
    if (score >= 70 || (window.__bonusHasBonus && window.__bonusInWindow)) tabs.push({ key: 'bonus', label: 'BONUS' });
    if (score >= 90) tabs.push({ key: 'boost', label: 'BOOST' });
    tabsEl.innerHTML = '';
    tabs.forEach((t, i) => {
        if (i > 0) {
            const sep = document.createElement('span');
            sep.className = 'benefit-sep';
            sep.textContent = '|';
            tabsEl.appendChild(sep);
        }
        const btn = document.createElement('button');
        btn.className = 'benefit-tab inactive';
        btn.dataset.tab = t.key;
        btn.textContent = t.label;
        if (t.key === 'bonus' && window.__bonusClaimLive) {
            const dot = document.createElement('span'); // "claim available" indicator
            dot.className = 'benefit-tab-claim-dot';
            btn.appendChild(dot);
        }
        btn.addEventListener('click', () => switchBenefitTab(t.key));
        tabsEl.appendChild(btn);
    });
    // Default: BONUS during the last-day→5th claim window (so they can claim), else REWARDS
    const defaultTab = (window.__bonusClaimLive && tabs.some(t => t.key === 'bonus')) ? 'bonus' : 'rewards';
    switchBenefitTab(defaultTab);
}

// Shared grey label shown on top of the card; swapped in when the active tab changes.
const AB_LABELS = {
    rewards: 'REWARDS AVAILABLE <button class="tt-btn" onclick="openTooltip(\'rewards\')" aria-label="What are Rewards?"><i class="fas fa-gift" style="font-size:9px;"></i></button>',
    bonus: 'CASHBACK EARNED <button class="tt-btn" onclick="openTooltip(\'cashback\')" aria-label="About the Cash Back Bonus"><i class="fas fa-question" style="font-size:9px;"></i></button>',
    boost: 'RANK BOOSTS <button class="tt-btn" onclick="openTooltip(\'boost\')" aria-label="What are Rank Boosts?"><i class="fas fa-question" style="font-size:9px;"></i></button>'
};

function switchBenefitTab(name) {
    document.querySelectorAll('#benefitsSection .benefit-pane').forEach(p => {
        p.classList.toggle('active', p.dataset.pane === name);
    });
    document.querySelectorAll('#benefitsTabs .benefit-tab').forEach(b => {
        const on = b.dataset.tab === name;
        b.classList.toggle('active', on);
        b.classList.toggle('inactive', !on);
    });
    const lbl = document.getElementById('ab_activeLabel');
    if (lbl && AB_LABELS[name]) lbl.innerHTML = AB_LABELS[name];
}
window.renderAgencyBenefits = renderAgencyBenefits;
window.switchBenefitTab = switchBenefitTab;

function updateRank() {
    // Firestore path — allCreators only holds this one creator (the public
    // roster is never fetched), so a cross-creator sort here would always
    // return #1 of 1. The migration precomputes overallRank/totalCreators/
    // diamondsToNextRank on the creator's own doc — use those directly.
    if (myData.overallRank != null) {
        const myRank = myData.overallRank;
        const total = myData.totalCreators || 1;

        document.getElementById('currentRank').textContent = '#' + myRank;
        document.getElementById('totalCreators').textContent = total;

        const progress = Math.max(5, 100 - (myRank / total * 100));
        document.getElementById('rankBar').style.width = progress + '%';

        if (myRank > 1) {
            const gap = myData.diamondsToNextRank || 0;
            const targetRank = myRank - 1;
            document.getElementById('rankGoal').textContent = formatNumber(gap) + ' more diamonds to reach #' + targetRank;
        } else {
            document.getElementById('rankGoal').textContent = "You're #1! Keep crushing it! 🔥";
        }
        return;
    }

    const sorted = [...allCreators].sort((a, b) => (b.diamonds || 0) - (a.diamonds || 0));
    const myRank = sorted.findIndex(c => c.username === myData.username) + 1;
    
    document.getElementById('currentRank').textContent = '#' + myRank;
    document.getElementById('totalCreators').textContent = allCreators.length;
    
    // Rank progress
    const progress = Math.max(5, 100 - (myRank / allCreators.length * 100));
    document.getElementById('rankBar').style.width = progress + '%';
    
    // Next rank goal
    if (myRank > 1) {
        const nextCreator = sorted[myRank - 2];
        const gap = (nextCreator.diamonds || 0) - (myData.diamonds || 0);
        const targetRank = myRank - 1;
        document.getElementById('rankGoal').textContent = formatNumber(gap) + ' more diamonds to reach #' + targetRank;
    } else {
        document.getElementById('rankGoal').textContent = "You're #1! Keep crushing it! 🔥";
    }
}

function updateActivityStats() {
    // Activity Stats Row may have been removed - safely check all elements
    try {
        // Use ACTIVITY LEVEL values (M/Q columns) for current stats
        const hoursValue = document.getElementById('hoursValue');
        if (hoursValue) hoursValue.textContent = (myData.hours || 0).toFixed(1) + 'h';
        
        const streamsValue = document.getElementById('streamsValue');
        if (streamsValue) streamsValue.textContent = myData.liveStreams || 0;
        
        const daysValue = document.getElementById('daysValue');
        if (daysValue) daysValue.textContent = myData.validLiveDays || 0;
        
        // Calculate hourly rate (diamonds per hour)
        const hours = myData.hours || 0;
        const diamonds = myData.diamonds || 0;
        const hourlyRate = hours > 0 ? Math.round(diamonds / hours) : 0;
        const hourlyRateValue = document.getElementById('hourlyRateValue');
        if (hourlyRateValue) hourlyRateValue.textContent = formatNumber(hourlyRate) + ' 💎/h';
        
        // Hours goal mini bar - use hoursGoal from column
        const hoursFill = document.getElementById('hoursFill');
        const hoursGoalText = document.getElementById('hoursGoalText');
        if (hoursFill && hoursGoalText) {
            const hoursGoal = myData.hoursGoal || 60;
            const hourPct = Math.min(100, ((myData.hours || 0) / hoursGoal) * 100);
            hoursFill.style.width = hourPct + '%';
            hoursGoalText.textContent = hoursGoal + 'h';
        }
    } catch (e) {
        console.log('Activity Stats elements not found (may have been removed):', e.message);
    }
}

function updateGoals() {
    // Calculate time-based pace
    const now = new Date();
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const today = now.getDate();
    // Data pipeline reports through yesterday — today's activity isn't synced
    // yet, so "days elapsed" means completed reporting days, not the calendar
    // day-in-progress. (Marco: system showed day 2 with only 1 day of data in.)
    const daysElapsed = Math.max(0, today - 1);
    const daysLeft = daysInMonth - daysElapsed;
    const timeElapsedPct = daysElapsed / daysInMonth; // 0.0 to 1.0
    
    document.getElementById('daysRemaining').textContent = `${daysLeft} days left in month (${daysElapsed}/${daysInMonth})`;
    
    const goals = [
        {
            name: 'Streaming Days',
            icon: 'fa-calendar',
            current: myData.validLiveDays || 0,
            target: myData.monthGoal || myData.daysMonth || myData.daysGoal || 22,
            unit: ' days'
        },
        {
            name: 'Hours Goal',
            icon: 'fa-clock',
            current: myData.hours || 0,
            target: myData.hoursMonth || myData.hoursGoal || 80,
            unit: 'h'
        },
        {
            name: 'Diamonds Target',
            icon: 'fa-gem',
            current: myData.diamondsCurrent || myData.diamonds || 0,
            target: myData.tierGoal || myData.diamondsGoal || 0,
            unit: ''
        }
    ];
    
    // DEBUG: Log goal values
    console.log('DEBUG Goals for', myData.username, ':', 
        'daysGoal=' + myData.daysGoal,
        'hoursGoal=' + myData.hoursGoal,
        'tierGoal=' + myData.tierGoal, 
        'diamondsGoal=' + myData.diamondsGoal,
        'liveStreams=' + myData.liveStreams,
        'timeElapsed=' + (timeElapsedPct * 100).toFixed(1) + '%'
    );
    
    document.getElementById('goalsGrid').innerHTML = goals.map(g => {
        const pct = Math.min(100, (g.current / g.target) * 100);
        
        // Calculate pace status based on time elapsed
        // Expected progress = target * timeElapsedPct
        const expectedProgress = g.target * timeElapsedPct;
        const pacePct = expectedProgress > 0 ? (g.current / expectedProgress) * 100 : 100;
        
        // Determine status based on pace (not just total)
        let status = 'behind';
        let paceLabel = 'Behind pace';
        if (pacePct >= 100) {
            status = 'excelling';
            paceLabel = pacePct >= 150 ? 'Crushing it! 🚀' : 'On pace';
        } else if (pacePct >= 80) {
            status = 'on-track';
            paceLabel = 'Close to pace';
        } else if (pacePct >= 50) {
            status = 'behind';
            paceLabel = 'Behind pace';
        } else {
            status = 'at-risk';
            paceLabel = 'Way behind';
        }
        
        // If already at 100% of goal, always show as on-track/excelling
        if (pct >= 100) {
            status = 'excelling';
            paceLabel = 'Goal complete! 🎉';
        }
        
        return `
            <div class="goal-card">
                <div class="goal-header">
                    <div class="goal-title">
                        <i class="fas ${g.icon}"></i>
                        <span>${g.name}</span>
                    </div>
                    <span class="goal-status ${status}">${paceLabel}</span>
                </div>
                <div class="goal-progress-bar">
                    <div class="goal-progress-fill ${status}" style="width: ${pct}%"></div>
                </div>
                <div class="goal-numbers">
                    <span>${formatNumber(g.current)}${g.unit} / ${formatNumber(g.target)}${g.unit}</span>
                    <span>${pct.toFixed(0)}% complete</span>
                </div>
                <div class="goal-pace" style="font-size: 0.75rem; color: var(--text-secondary); margin-top: 4px;">
                    Expected by now: ${formatNumber(Math.round(expectedProgress))}${g.unit} (${pacePct.toFixed(0)}% of expected)
                </div>
            </div>
        `;
    }).join('');
}

// Load creator historical trends from real 6-month data
let creatorTrends = {};
let trendMonths = [];

// Load detailed rewards from rewards-history.csv
// CSV format: CID,TikTok,Type,Date,Plus,Minus
async function loadDetailedRewards() {
    try {
        // Try rewards-history.csv FIRST (regularly updated), then fallback
        const cacheBuster = Date.now() + Math.random();
        
        let response = await fetch('data/rewards-history.csv?v=' + cacheBuster);
        if (!response.ok) {
            console.log('DEBUG - rewards-history.csv not found, trying rewards.csv...');
            response = await fetch('data/rewards.csv?v=' + cacheBuster);
        }
        
        if (!response.ok) throw new Error('Failed to load rewards file');
        
        const csvText = await response.text();
        const lines = csvText.trim().split('\n');
        
        const rewardsByCreator = {};
        let rowCount = 0;
        
        // Parse CSV properly handling quoted values with commas
        for (let i = 1; i < lines.length; i++) {
            const line = lines[i];
            const values = [];
            let inQuotes = false;
            let current = '';
            
            for (let j = 0; j < line.length; j++) {
                const char = line[j];
                if (char === '"') {
                    inQuotes = !inQuotes;
                } else if (char === ',' && !inQuotes) {
                    values.push(current.trim().replace(/^"|"$/g, ''));
                    current = '';
                } else {
                    current += char;
                }
            }
            values.push(current.trim().replace(/^"|"$/g, ''));
            
            // Need at least: CID, TikTok, Type, Date, Plus, Minus (6 columns)
            if (values.length < 6) continue;
            
            // Column A (index 0) = CID
            // Column B (index 1) = TikTok username
            // Column C (index 2) = Type
            // Column D (index 3) = Date
            // Column E (index 4) = Plus (rewards earned)
            // Column F (index 5) = Minus (gifted/cashed in)
            const username = values[1]?.toLowerCase().trim().replace(/^"|"$/g, '');
            const type = values[2]?.trim().replace(/^"|"$/g, '') || '';
            const date = values[3]?.trim().replace(/^"|"$/g, '') || '';
            const plus = values[4]?.trim().replace(/^"|"$/g, '').replace(/,/g, '') || ''; // Remove quotes and commas
            const minus = values[5]?.trim().replace(/^"|"$/g, '').replace(/,/g, '') || ''; // Remove quotes and commas
            
            if (!username) continue;
            
            rowCount++;
            
            if (!rewardsByCreator[username]) {
                rewardsByCreator[username] = [];
            }
            
            rewardsByCreator[username].push({
                type: type,
                date: date,
                plus: plus,
                minus: minus,
                icon: getRewardIcon(type)
            });
        }
        
        const creatorCount = Object.keys(rewardsByCreator).length;
        console.log('DEBUG - Loaded rewards for', creatorCount, 'creators,', rowCount, 'rows from CSV');
        console.log('DEBUG - Sample creators:', Object.keys(rewardsByCreator).slice(0, 5));
        return rewardsByCreator;
    } catch (e) {
        console.error('Failed to load detailed rewards:', e);
        return {};
    }
}

function getRewardIcon(type) {
    if (!type) return '🏆';
    const t = type.toLowerCase();
    if (t.includes('rumble')) return '🥊';
    if (t.includes('music') || t.includes('cypher')) return '🎵';
    if (t.includes('gaming')) return '🎮';
    if (t.includes('knockout')) return '💥';
    if (t.includes('award')) return '🏅';
    if (t.includes('bonus')) return '💰';
    if (t.includes('gifted')) return '🎁';
    if (t.includes('rookie')) return '🌟';
    if (t.includes('takeover')) return '🎤';
    if (t.includes('50k')) return '💎';
    return '🏆';
}

async function loadCreatorTrends() {
    try {
        const response = await fetch('data/creator_trends.json?v=' + Date.now());
        if (!response.ok) throw new Error('Failed to load trends file');
        const data = await response.json();
        
        trendMonths = data.months || [];
        creatorTrends = {};
        
        const creatorsArray = Array.isArray(data) ? data : (data.creators || []);
        creatorsArray.forEach(t => {
            creatorTrends[t.username] = t;
        });
        
        console.log('DEBUG - Loaded trends for', Object.keys(creatorTrends).length, 'creators');
    } catch (e) {
        console.error('Failed to load trends:', e);
        creatorTrends = {};
    }
}

// Extra insight chips for the all-time chart (lifetime total + best month). Empty otherwise.
function allTimeInsights() {
    if (!allTimeOverride || !allTimeOverride.diamondsHistory) return '';
    const hist = allTimeOverride.diamondsHistory, months = allTimeOverride.months || [];
    let total = 0, best = -1, bestIdx = -1;
    hist.forEach((v, i) => { if (v == null) return; total += v; if (v > best) { best = v; bestIdx = i; } });
    if (bestIdx < 0) return '';
    const bm = (months[bestIdx] || '').split(' ');
    const bestLabel = bm.length === 2 ? bm[0].slice(0, 3) + " '" + bm[1].slice(2) : (months[bestIdx] || '');
    return `
        <div class="insight-item">
            <span>🌈</span>
            <span>${formatNumber(total)} lifetime diamonds</span>
        </div>
        <div class="insight-item positive">
            <span>🦄</span>
            <span>Best month: ${bestLabel} · ${formatNumber(best)} 💎</span>
        </div>`;
}

function initPerformanceChart() {
    console.log('DEBUG - initPerformanceChart called');
    try {
        const ctx = document.getElementById('performanceChart');
        console.log('DEBUG - Canvas element:', ctx);
        if (!ctx) {
            console.error('ERROR: performanceChart canvas not found');
            return;
        }
        
        // Force canvas to have proper dimensions
        ctx.style.width = '100%';
        ctx.style.height = '100%';
        
        // Use real 6-month data if available - try exact match first, then case-insensitive
        let trends = creatorTrends[myData.username];
        
        // If not found, try case-insensitive match
        if (!trends) {
            const usernameLower = myData.username.toLowerCase();
            const matchingKey = Object.keys(creatorTrends).find(key => 
                key.toLowerCase() === usernameLower
            );
            if (matchingKey) {
                trends = creatorTrends[matchingKey];
                console.log('DEBUG - Found trends via case-insensitive match:', matchingKey);
            }
        }
        
        console.log('DEBUG - Looking for username:', myData.username);
        console.log('DEBUG - Available usernames count:', Object.keys(creatorTrends).length);
        console.log('DEBUG - Chart trends found:', trends ? 'YES' : 'NO');
        
        // Use month labels dynamically from HISTORY data
        const labels = trendMonths.length >= 5 
            ? [...trendMonths.slice(-5).map(m => m.split(' ')[0]), 'Current']
            : ['Month 1', 'Month 2', 'Month 3', 'Month 4', 'Month 5', 'Current'];
        
        // Get current month live data from myData (daily CSV - column T for diamonds, V for tier)
        const currentDiamonds = myData.diamonds || 0;
        const currentTier = myData.tier || 0;
        
        // Tier data: completed months only — current month tier isn't final yet
        // -1 = not applicable → null (not plotted), 0 = 0, 1+ = as-is
        const tierVal = (v) => { const n = parseInt(v); return (isNaN(n) || n < 0) ? null : n; };
        const currentTierPlot = tierVal(myData.tier);

        allTimeOverride = allTimeActive ? allTimeData : null;

        // Creators with all-time data get two tabs: 6 Month | All-Time (toggle re-renders the chart)
        const chartSec = document.getElementById('performanceChart').closest('.section-card');
        if (allTimeData && chartSec) {
            const tabsEl = chartSec.querySelector('.chart-tabs');
            if (tabsEl && !tabsEl.querySelector('[data-period="alltime"]')) {
                tabsEl.innerHTML = '<button class="chart-tab" data-period="history">6-Month</button>' +
                                   '<button class="chart-tab" data-period="alltime">All-Time History</button>';
            }
            chartSec.querySelectorAll('.chart-tab').forEach(t => { if (t.dataset.period !== 'lifetime') t.classList.toggle('active', (t.dataset.period === 'alltime') === allTimeActive); });
            const h2El = chartSec.querySelector('.section-header h2');
            if (h2El && !chartSec.dataset.origH2) chartSec.dataset.origH2 = h2El.innerHTML;
            if (!allTimeActive) {
                chartSec.classList.remove('at-unicorn');
                if (h2El) h2El.innerHTML = chartSec.dataset.origH2;
            }
        }

        let hasRealData, trimmedLabels, trimmedData, trimmedTier;
        let atBestIdx = -1; // index of the best completed month (all-time view only)

        if (allTimeOverride && allTimeOverride.diamondsHistory) {
            // Opt-in full multi-year history for this one creator (see loadAllTimeOverride) —
            // replaces the standard 6-month window for HER chart only. Tier isn't tracked
            // that far back, so only the live Current tier is plotted.
            hasRealData = true;
            const shortMonth = (m) => {
                const parts = m.split(' ');
                return parts[0].slice(0, 3) + " '" + parts[1].slice(2);
            };
            const atHist = allTimeOverride.diamondsHistory;
            // Start the chart at her first real month instead of a year of empty slots
            let atFirst = atHist.findIndex(v => v != null && v > 0);
            if (atFirst < 0) atFirst = 0;
            const nowD = new Date();
            const curLabel = nowD.toLocaleString('en-US', { month: 'short' }) + " '" + String(nowD.getFullYear()).slice(2) + ' (so far)';
            trimmedLabels = [...allTimeOverride.months.slice(atFirst).map(shortMonth), curLabel];
            trimmedData = [...atHist.slice(atFirst), currentDiamonds];
            // Tier: plot the months we have tier data for (the trends window) + live current tier
            trimmedTier = trimmedData.map(() => null);
            if (trends && Array.isArray(trends.tierHistory) && trendMonths.length) {
                const atMonths = allTimeOverride.months.slice(atFirst);
                trendMonths.forEach((m, i) => {
                    const k = atMonths.indexOf(m);
                    if (k >= 0) trimmedTier[k] = tierVal(trends.tierHistory[i]);
                });
            }
            trimmedTier[trimmedTier.length - 1] = currentTierPlot;

            trimmedData.forEach((v, i) => { if (i < trimmedData.length - 1 && v != null && (atBestIdx < 0 || v > trimmedData[atBestIdx])) atBestIdx = i; });

            const atSection = document.getElementById('performanceChart').closest('.section-card');
            if (atSection) {
                // Rainbows-and-unicorns theme, scoped to this card only
                atSection.classList.add('at-unicorn');
                if (!document.getElementById('atUnicornCss')) {
                    const st = document.createElement('style');
                    st.id = 'atUnicornCss';
                    st.textContent = `
.section-card.at-unicorn{position:relative;border:1px solid transparent;background:linear-gradient(#15101c,#15101c) padding-box,linear-gradient(135deg,#ff6ec7,#c084fc,#7dd3fc,#6ee7b7,#fde68a,#ff6ec7) border-box;box-shadow:0 0 48px rgba(192,132,252,.16),0 0 0 1px rgba(255,255,255,.02) inset}
.section-card.at-unicorn::before{content:"";position:absolute;inset:0;pointer-events:none;border-radius:inherit;opacity:.9;background:radial-gradient(circle at 12% 22%,rgba(255,255,255,.14) 0 1.5px,transparent 2.5px),radial-gradient(circle at 78% 18%,rgba(255,255,255,.16) 0 1px,transparent 2px),radial-gradient(circle at 55% 72%,rgba(255,255,255,.1) 0 1.5px,transparent 2.5px),radial-gradient(circle at 32% 86%,rgba(255,255,255,.1) 0 1px,transparent 2px),radial-gradient(circle at 91% 76%,rgba(255,255,255,.12) 0 1.5px,transparent 2.5px),radial-gradient(circle at 44% 12%,rgba(255,255,255,.08) 0 1px,transparent 2px),radial-gradient(ellipse at 50% 0%,rgba(192,132,252,.12),transparent 60%)}
.section-card.at-unicorn>*{position:relative}
.section-card.at-unicorn .at-title{background:linear-gradient(90deg,#ff6ec7,#c084fc,#7dd3fc,#6ee7b7,#fde68a);-webkit-background-clip:text;background-clip:text;color:transparent;font-weight:800;letter-spacing:-.2px}
.section-card.at-unicorn .chart-tab.active{background:linear-gradient(90deg,#ff6ec7,#c084fc,#7dd3fc);color:#1a1020;border:0;font-weight:700}
.section-card.at-unicorn .chart-insights{border-color:rgba(192,132,252,.18)}
.section-card.at-unicorn .insight-item{color:#e9ddff}
.section-card.at-unicorn .insight-item.positive{color:#6ee7b7}
.at-history-wrap{max-height:460px;overflow:auto;border-radius:10px}
.at-history-wrap thead th{position:sticky;top:0;background:#111;z-index:1}
`;
                    document.head.appendChild(st);
                }
                const atH2 = atSection.querySelector('.section-header h2');
                if (atH2) atH2.innerHTML = '🦄 <span class="at-title">Your Journey</span> 🌈';
                const atTable = document.querySelector('.history-table');
                if (atTable && !atTable.parentNode.classList.contains('at-history-wrap')) {
                    const wrap = document.createElement('div');
                    wrap.className = 'at-history-wrap';
                    atTable.parentNode.insertBefore(wrap, atTable);
                    wrap.appendChild(atTable);
                }
            }
        } else {
            // Check if we have real history data
            hasRealData = trends && trends.diamondsHistory && trends.diamondsHistory.length >= 5;

            // Build dataPoints: Past months from history JSON, Current from live data
            let dataPoints;
            if (hasRealData) {
                // Use indices from end of array to get the 5 past months dynamically
                const hist = trends.diamondsHistory;
                const len = hist.length;
                dataPoints = [
                    hist[len - 5] || 0,
                    hist[len - 4] || 0,
                    hist[len - 3] || 0,
                    hist[len - 2] || 0,
                    hist[len - 1] || 0,
                    currentDiamonds            // Current (live from daily CSV)
                ];
                console.log('DEBUG - Using merged data (history + live Current):', dataPoints);
            } else {
                // Fallback: use available data
                const lastMonth = myData.diamondsLastMonth || currentDiamonds;
                const twoMonthsAgo = myData.diamondsTwoMonthsAgo || lastMonth;
                dataPoints = [
                    twoMonthsAgo * 0.85 || currentDiamonds * 0.7,
                    twoMonthsAgo * 0.92 || currentDiamonds * 0.8,
                    twoMonthsAgo || currentDiamonds * 0.85,
                    lastMonth * 0.95 || currentDiamonds * 0.9,
                    lastMonth || currentDiamonds * 0.95,
                    currentDiamonds
                ];
                console.log('DEBUG - Using fallback data:', dataPoints);
            }

            const tierLM = tierVal(myData.tierLastMonth);
            // Default for first-month creators: Tier LM in the March slot, current tier in Current slot
            let tierData = [null, null, null, null, tierLM, currentTierPlot];
            if (trends && trends.tierHistory && trends.tierHistory.length >= 5) {
                const hist = trends.tierHistory;
                const len = hist.length;
                // Take the 5 most recent completed months, Current slot = live April tier
                tierData = [
                    tierVal(hist[len - 5]),
                    tierVal(hist[len - 4]),
                    tierVal(hist[len - 3]),
                    tierVal(hist[len - 2]),
                    tierVal(hist[len - 1]),
                    currentTierPlot
                ];
            }

            // For newer creators, trim leading zero months so chart starts at first real data point
            let trimStart = 0;
            for (let i = 0; i < dataPoints.length - 1; i++) {
                if ((dataPoints[i] || 0) === 0 && (tierData[i] === null || tierData[i] === 0)) {
                    trimStart = i + 1;
                } else {
                    break;
                }
            }
            trimmedLabels = labels.slice(trimStart);
            trimmedData = dataPoints.slice(trimStart);
            trimmedTier = tierData.slice(trimStart);

            // Month-1 creators trim down to a single "Current" point. If a last-month tier
            // exists, prepend a previous-month slot that plots ONLY the Tier LM (no diamonds
            // dot), so the green Tier line shows a short trajectory into Current.
            if (trimmedData.length === 1 && tierLM !== null) {
                const prevLabel = labels[labels.length - 2] || 'Last Month';
                trimmedLabels = [prevLabel, ...trimmedLabels];
                trimmedData = [null, ...trimmedData];        // no pink dot for the prior month
                trimmedTier = [tierLM, ...trimmedTier];      // green Tier-LM dot only
            }

            // Center the real data: pad an EQUAL number of empty slots on each side so the
            // data cluster always sits dead-center, regardless of how many points there are.
            const MIN_WIDTH = 5;
            if (trimmedLabels.length < MIN_WIDTH) {
                const padEach = Math.ceil((MIN_WIDTH - trimmedLabels.length) / 2);
                const blanks = () => Array(padEach).fill(null);
                trimmedLabels = [...Array(padEach).fill(''), ...trimmedLabels, ...Array(padEach).fill('')];
                trimmedData  = [...blanks(), ...trimmedData, ...blanks()];
                trimmedTier  = [...blanks(), ...trimmedTier, ...blanks()];
            }
        }

        const tabLabelEl = document.querySelector('.chart-tab[data-period="history"]');
        if (tabLabelEl && !allTimeData) tabLabelEl.textContent = '6-Month';

        console.log('DEBUG - Chart labels:', trimmedLabels);
        console.log('DEBUG - Chart dataPoints:', trimmedData);

    const data = {
        labels: trimmedLabels,
        datasets: [{
            label: 'My Diamonds',
            data: trimmedData,
            borderColor: allTimeOverride ? (c => {
                const { ctx: g, chartArea: a } = c.chart;
                if (!a) return '#c084fc';
                const gr = g.createLinearGradient(a.left, 0, a.right, 0);
                ['#ff6ec7', '#c084fc', '#7dd3fc', '#6ee7b7', '#fde68a', '#ff9ecf'].forEach((col, i, arr) => gr.addColorStop(i / (arr.length - 1), col));
                return gr;
            }) : '#ff0044',
            backgroundColor: allTimeOverride ? (c => {
                const { ctx: g, chartArea: a } = c.chart;
                if (!a) return 'rgba(192,132,252,0.15)';
                const gr = g.createLinearGradient(0, a.top, 0, a.bottom);
                gr.addColorStop(0, 'rgba(255,110,199,0.38)');
                gr.addColorStop(0.5, 'rgba(192,132,252,0.18)');
                gr.addColorStop(1, 'rgba(125,211,252,0.02)');
                return gr;
            }) : 'rgba(255, 0, 68, 0.1)',
            fill: true,
            tension: 0.4,
            borderWidth: 3,
            pointBackgroundColor: allTimeOverride ? '#fff' : '#ff0044',
            pointBorderColor: allTimeOverride ? (c => c.dataIndex === atBestIdx ? '#fde68a' : '#c084fc') : '#fff',
            pointBorderWidth: 2,
            pointRadius: allTimeOverride
                ? (c => (c.dataIndex === atBestIdx || c.dataIndex >= trimmedData.length - 2) ? 4 : 0)
                : (hasRealData ? 4 : 6),
            pointHoverRadius: 5,
            spanGaps: !!allTimeOverride,
            // Current month is still in progress: draw its connector dashed
            segment: allTimeOverride ? {
                borderDash: c => c.p1DataIndex === trimmedData.length - 1 ? [6, 6] : undefined
            } : undefined,
            yAxisID: 'y'
        },
        {
            label: 'Tier',
            data: trimmedTier,
            borderColor: allTimeOverride ? '#6ee7b7' : '#00ff88',
            backgroundColor: 'transparent',
            borderWidth: 2,
            borderDash: [5, 5],
            tension: 0,
            pointRadius: 4,
            pointBackgroundColor: allTimeOverride ? '#6ee7b7' : '#00ff88',
            yAxisID: 'y1'
        }]
    };
    
    // Destroy existing chart if it exists
    if (performanceChart) {
        performanceChart.destroy();
    }
    
    console.log('DEBUG - Creating chart with data:', data);
    
    // Detect mobile for smaller chart elements
    const isMobile = window.innerWidth < 768;
    
    // Unicorn horn rising from her best month (all-time view only)
    const unicornHornPlugin = {
        id: 'unicornHorn',
        afterDatasetsDraw(chart) {
            if (!allTimeOverride || atBestIdx < 0) return;
            const pt = chart.getDatasetMeta(0).data[atBestIdx];
            if (!pt) return;
            const { x, y } = pt.getProps(['x', 'y'], true);
            const g = chart.ctx, H = isMobile ? 34 : 46, W = isMobile ? 11 : 14;
            g.save();
            g.translate(x, y - 3);
            g.rotate(-0.14);
            g.beginPath();
            g.moveTo(-W / 2, 0);
            g.quadraticCurveTo(-W / 4, -H * 0.55, 0, -H);
            g.quadraticCurveTo(W / 4, -H * 0.55, W / 2, 0);
            g.closePath();
            const grad = g.createLinearGradient(0, 0, 0, -H);
            grad.addColorStop(0, '#ff9ecf');
            grad.addColorStop(0.5, '#fde68a');
            grad.addColorStop(1, '#fffbe6');
            g.fillStyle = grad;
            g.shadowColor = 'rgba(253,230,138,0.85)';
            g.shadowBlur = 14;
            g.fill();
            g.shadowBlur = 0;
            g.clip();
            g.strokeStyle = 'rgba(192,132,252,0.8)';
            g.lineWidth = 2;
            for (let i = 1; i <= 5; i++) {
                const yy = -H * i / 6;
                g.beginPath();
                g.moveTo(-W / 2, yy + 5);
                g.lineTo(W / 2, yy - 5);
                g.stroke();
            }
            g.restore();
            g.save();
            g.font = (isMobile ? 11 : 13) + 'px sans-serif';
            g.textAlign = 'center';
            g.fillText('✨', x + (isMobile ? 10 : 13), y - H - 2);
            g.restore();
        }
    };

    performanceChart = new Chart(ctx, {
        type: 'line',
        data: data,
        plugins: allTimeOverride ? [unicornHornPlugin] : [],
        options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { top: allTimeOverride ? (isMobile ? 40 : 54) : 0 } },
            interaction: {
                mode: 'index',
                intersect: false
            },
            plugins: {
                legend: { 
                    display: hasRealData && !isMobile,
                    labels: { 
                        color: '#888',
                        font: { size: isMobile ? 10 : 12 }
                    }
                },
                tooltip: {
                    backgroundColor: allTimeOverride ? '#1b1326' : '#1a1a1a',
                    borderColor: allTimeOverride ? '#c084fc' : '#333',
                    borderWidth: 1,
                    titleColor: '#fff',
                    bodyColor: '#ccc',
                    titleFont: { size: isMobile ? 11 : 13 },
                    bodyFont: { size: isMobile ? 10 : 12 },
                    includeInvisible: true,
                    callbacks: {
                        label: function(context) {
                            if (context.dataset.label === 'Tier') {
                                const v = context.parsed.y;
                                if (v === null || v === undefined || isNaN(v)) return 'Tier: Undefined';
                                return 'Tier ' + v;
                            }
                            const v = context.parsed.y;
                            if (v === null || v === undefined || isNaN(v)) return null;
                            if (allTimeOverride && context.dataIndex === atBestIdx) return formatNumber(v) + ' 💎  🦄 best month';
                            return formatNumber(v) + ' 💎';
                        }
                    }
                }
            },
            scales: {
                y: {
                    grid: { color: 'rgba(255,255,255,0.05)' },
                    ticks: {
                        color: '#888',
                        font: { size: isMobile ? 9 : 11 },
                        maxTicksLimit: isMobile ? 4 : 6,
                        callback: v => formatNumber(v)
                    }
                },
                y1: {
                    type: 'linear',
                    display: true,
                    position: 'right',
                    grid: { display: false },
                    min: 1,
                    max: 10,
                    ticks: {
                        color: allTimeOverride ? '#6ee7b7' : '#00ff88',
                        font: { size: 9 },
                        stepSize: 1,
                        callback: v => 'T' + v
                    }
                },
                x: {
                    offset: !allTimeOverride,
                    grid: { display: false },
                    ticks: allTimeOverride ? {
                        // Years only along the bottom; tooltips carry the month
                        color: '#888',
                        font: { size: isMobile ? 10 : 11 },
                        autoSkip: false,
                        maxRotation: 0,
                        callback: function (v, i) {
                            const l = this.getLabelForValue(v) || '';
                            if (i === trimmedLabels.length - 1) return 'Now';
                            return l.indexOf('Jan') === 0 ? '20' + l.slice(-3).replace("'", '').trim() : '';
                        }
                    } : {
                        color: '#888',
                        font: { size: isMobile ? 8 : 10 }
                    }
                }
            }
        }
    });
    
    // Chart tabs - only real data, no estimation
    document.querySelectorAll('.chart-tab').forEach(tab => {
        if (tab.dataset.bound) return; // initPerformanceChart can re-run on toggle; bind once
        tab.dataset.bound = '1';
        tab.addEventListener('click', function() {
            if (allTimeData) {
                // Toggle between her All-Time view and the standard 6-month chart
                const wantAllTime = this.dataset.period === 'alltime';
                if (wantAllTime === allTimeActive) return;
                allTimeActive = wantAllTime;
                initPerformanceChart();
                return;
            }
            document.querySelectorAll('.chart-tab').forEach(t => t.classList.remove('active'));
            this.classList.add('active');

            // Always show real 6-month historical data with month names
            performanceChart.data.labels = labels;
            if (hasRealData) {
                const hist = trends.diamondsHistory;
                const len = hist.length;
                performanceChart.data.datasets[0].data = [
                    hist[len - 5] || 0,
                    hist[len - 4] || 0,
                    hist[len - 3] || 0,
                    hist[len - 2] || 0,
                    hist[len - 1] || 0,
                    myData.diamonds || 0       // Current
                ];
                // Also update tier data — 5 most recent completed months + live tier for Current
                if (trends.tierHistory && trends.tierHistory.length >= 5) {
                    const tierHist = trends.tierHistory;
                    const tLen = tierHist.length;
                    performanceChart.data.datasets[1].data = [
                        tierVal(tierHist[tLen - 5]),
                        tierVal(tierHist[tLen - 4]),
                        tierVal(tierHist[tLen - 3]),
                        tierVal(tierHist[tLen - 2]),
                        tierVal(tierHist[tLen - 1]),
                        tierVal(myData.tier)
                    ];
                }
            } else {
                // Fallback: use CSV data columns
                const current = myData.diamonds || 0;
                const lastMonth = myData.diamondsLastMonth || current;
                const twoMonthsAgo = myData.diamondsTwoMonthsAgo || lastMonth;
                performanceChart.data.datasets[0].data = [
                    twoMonthsAgo || current * 0.8,
                    lastMonth || current * 0.9,
                    current * 0.95,
                    current * 0.98,
                    current * 0.99,
                    current
                ];
            }
            performanceChart.update();
        });
    });
    
    // Insights using real data
    // Firestore path — allCreators only holds this one creator, so use the
    // agency average precomputed at migration time instead of reducing it.
    const avg = (myData.agencyAvgDiamonds != null && myData.agencyAvgDiamonds > 0)
        ? myData.agencyAvgDiamonds
        : allCreators.reduce((a, c) => a + (c.diamonds || 0), 0) / allCreators.length;
    const diff = (avg > 0) ? ((myData.diamonds || 0) - avg) / avg * 100 : 0;
    
    document.getElementById('chartInsights').innerHTML = `
        <div class="insight-item ${diff >= 0 ? 'positive' : 'negative'}">
            <i class="fas fa-chart-bar"></i>
            <span>${diff >= 0 ? '+' : ''}${diff.toFixed(1)}% vs agency average</span>
        </div>
        <div class="insight-item">
            <i class="fas fa-calculator"></i>
            <span>${formatNumber((myData.diamonds || 0) / (myData.hours || 1))} diamonds per hour</span>
        </div>
        ${allTimeInsights()}
    `;
    if (window.LifetimeChart && !allTimeData) LifetimeChart.attach({ uid: myData.creatorId, currentDiamonds: myData.diamonds || 0 });
    
    console.log('DEBUG - Chart created successfully');
    
    // Force chart to render
    if (performanceChart) {
        performanceChart.update();
        console.log('DEBUG - Chart updated/rendered');
    }
    
    } catch (error) {
        console.error('ERROR creating chart:', error);
        const container = document.querySelector('.chart-container');
        if (container) {
            container.innerHTML = '<p style="text-align:center;color:#888;padding:40px 20px;">Chart data unavailable. Refresh to try again.</p>';
        }
    }
}

function updateAchievements() {
    const achievements = [
        { name: 'Million Diamond Club', icon: '💎', unlocked: (myData.diamonds || 0) >= 1000000, desc: '1M+ diamonds' },
        { name: 'Stream Master', icon: '📺', unlocked: (myData.validLiveDays || 0) >= 22, desc: '22+ days streamed' },
        { name: 'Reward King', icon: '💰', unlocked: (myData.rewardsMonth && parseInt(myData.rewardsMonth.toString().replace(/,/g, '')) > 0) || (myData.bonus && parseFloat(myData.bonus.toString().replace(/[$,]/g, '')) > 0), desc: 'Earned a Bonus' },
        { name: 'Hour Crusher', icon: '⏰', unlocked: (myData.hours || 0) >= 90, desc: '90+ hours' },
        { name: 'Growth Star', icon: '🌟', unlocked: (myData.tierStatus || '').toLowerCase().includes('up'), desc: 'Ranked up tier' },
        { name: 'Top 10', icon: '👑', unlocked: false, desc: 'Reach top 10' } // Will update based on rank
    ];
    
    // Update Top 10 based on actual rank
    // Firestore path — allCreators only holds this one creator, so use the
    // overallRank precomputed at migration time instead of sorting it.
    if (myData.overallRank != null) {
        achievements[5].unlocked = myData.overallRank <= 10;
    } else {
        const sorted = [...allCreators].sort((a, b) => (b.diamonds || 0) - (a.diamonds || 0));
        const myRank = sorted.findIndex(c => c.username === myData.username) + 1;
        achievements[5].unlocked = myRank <= 10;
    }
    
    const unlockedCount = achievements.filter(a => a.unlocked).length;
    document.getElementById('achievementCount').textContent = `${unlockedCount}/${achievements.length} unlocked`;
    
    document.getElementById('achievementsGrid').innerHTML = achievements.map(a => `
        <div class="achievement-item ${a.unlocked ? 'unlocked' : ''}">
            <div class="achievement-icon">${a.icon}</div>
            <div class="achievement-name">${a.name}</div>
            <div class="achievement-desc">${a.desc}</div>
        </div>
    `).join('');
}

function updateHistory() {
    // Dynamic: use all 6 months from the HISTORY header
    const periods = (typeof trendMonths !== 'undefined' && trendMonths.length >= 6)
        ? trendMonths.map(m => m.split(' ')[0])
        : ['Month 1', 'Month 2', 'Month 3', 'Month 4', 'Month 5', 'Month 6'];
    
    // Use real earnings history from historical CSV (Revenue columns AJ-AO)
    let earningsData = [];
    let trends = null;

    if (myData.earningsHistory && myData.earningsHistory.length >= 6) {
        // Use real earnings from CSV - reverse to match chronological order
        earningsData = [...myData.earningsHistory].reverse();
    } else {
        // Fallback to trends data or calculated estimates
        trends = creatorTrends[myData.username];

        // Case-insensitive lookup
        if (!trends) {
            const usernameLower = myData.username.toLowerCase();
            const matchingKey = Object.keys(creatorTrends).find(key =>
                key.toLowerCase() === usernameLower
            );
            if (matchingKey) trends = creatorTrends[matchingKey];
        }

        if (trends && trends.diamondsHistory && trends.diamondsHistory.length >= 6) {
            // FIX: Convert trends data to earningsData format
            const revenueHist = trends.revenueHistory || [];
            const bonusHist = trends.bonusHistory || [];
            const tierHist = trends.tierHistory || [];

            // Dynamically take the last 6 months
            const startIdx = Math.max(0, trends.diamondsHistory.length - 6);
            earningsData = trends.diamondsHistory.slice(startIdx).map((diamonds, idx) => {
                const realIdx = startIdx + idx;
                let revenue = revenueHist[realIdx];
                if (!revenue || revenue === 0) {
                    revenue = Math.round(diamonds * 0.005);
                }
                let bonus = parseFloat(bonusHist[realIdx]) || 0;
                // HISTORY.csv has no bonus column for the just-closed month, so the latest
                // month's bonusHistory entry is 0. Backfill from the live snapshot columns
                // (the same source the CLAIM card uses) so the row matches the claim figure.
                if (bonus <= 0) {
                    const monthKey = monthLabelToKey(trendMonths[realIdx]);
                    const fb = resolveMonthBonus(monthKey, myData);
                    if (fb > 0) bonus = fb;
                }

                return {
                    diamonds: diamonds,
                    revenue: '$' + Math.round(revenue).toLocaleString('en-US'),
                    rawRevenue: revenue,
                    bonus: bonus,
                    bonusStr: bonus > 0 ? '$' + Math.round(bonus).toLocaleString('en-US') : '--',
                    tier: tierHist[realIdx] ?? null
                };
            });

        } else {
            trends = null;
            // Fallback: build from available data with estimated revenue
            const current = myData.diamonds || 0;
            const lastMonth = myData.diamondsLastMonth || current;
            const twoMonthsAgo = myData.diamondsTwoMonthsAgo || lastMonth;
            earningsData = [
                { diamonds: Math.round(twoMonthsAgo * 0.8 || current * 0.65), revenue: '$0.00', rawRevenue: 0, bonus: 0, bonusStr: '--', tier: null },
                { diamonds: Math.round(twoMonthsAgo * 0.85 || current * 0.7), revenue: '$0.00', rawRevenue: 0, bonus: 0, bonusStr: '--', tier: null },
                { diamonds: Math.round(twoMonthsAgo * 0.92 || current * 0.8), revenue: '$0.00', rawRevenue: 0, bonus: 0, bonusStr: '--', tier: null },
                { diamonds: Math.round(twoMonthsAgo || current * 0.85), revenue: '$0.00', rawRevenue: 0, bonus: 0, bonusStr: '--', tier: null },
                { diamonds: Math.round(lastMonth * 0.95 || current * 0.9), revenue: '$0.00', rawRevenue: 0, bonus: 0, bonusStr: '--', tier: null },
                { diamonds: Math.round(lastMonth || current * 0.95), revenue: '$0.00', rawRevenue: 0, bonus: 0, bonusStr: '--', tier: null }
            ];
        }
    }
    
    // All-time override (opt-in by username): prepend her earlier months ahead of the
    // standard 6-month window. Older months have diamonds only — $ is estimated at 0.005,
    // bonus/tier/days/hours weren't tracked. Everyone else: untouched.
    let atOffset = 0;
    let periodsOut = periods;
    if (allTimeOverride && allTimeOverride.diamondsHistory && trendMonths.length >= 6 && earningsData.length >= 6) {
        const atM = allTimeOverride.months || [], atH = allTimeOverride.diamondsHistory;
        const cut = atM.indexOf(trendMonths[0]);
        const end = cut >= 0 ? cut : atM.length;
        let first = atH.findIndex(v => v != null && v > 0);
        if (first < 0) first = 0;
        const pre = [], preP = [];
        for (let i = first; i < end; i++) {
            const d = atH[i] || 0;
            const rev = Math.round(d * 0.005);
            pre.push({ diamonds: d, revenue: '$' + rev.toLocaleString('en-US'), rawRevenue: rev, bonus: 0, bonusStr: '--', tier: null });
            preP.push(atM[i]);
        }
        atOffset = pre.length;
        earningsData = [...pre, ...earningsData];
        periodsOut = [...preP, ...trendMonths].map(m => {
            const q = m.split(' ');
            return q.length === 2 ? q[0].slice(0, 3) + " '" + q[1].slice(2) : m;
        });
    }
    historyIndexOffset = atOffset;

    // Resolve this creator's trend record for per-month Days/Hours. Done independently of the
    // earnings-history path above (which leaves `trends` null for creators with a myData.earningsHistory).
    let hdTrend = creatorTrends[myData.username];
    if (!hdTrend) {
        const ul = myData.username.toLowerCase();
        const k = Object.keys(creatorTrends).find(key => key.toLowerCase() === ul);
        if (k) hdTrend = creatorTrends[k];
    }
    const daysHist = (hdTrend && hdTrend.daysHistory) || [];
    const hoursHist = (hdTrend && hdTrend.hoursHistory) || [];

    // Build rows with calculated changes using Revenue + Bonus
    const rows = periodsOut.map((period, index) => {
        const data = earningsData[index] || { diamonds: 0, revenue: '$0.00', rawRevenue: 0, bonus: 0, bonusStr: '--', tier: null };
        const diamonds = parseInt(data.diamonds) || 0;
        const prevData = index > 0 ? earningsData[index - 1] : null;

        let change = '--';
        if (prevData) {
            const currentTotal = (data.rawRevenue || (diamonds * 0.005)) + (data.bonus || 0);
            const prevTotal = (prevData.rawRevenue || (parseInt(prevData.diamonds || 0) * 0.005)) + (prevData.bonus || 0);

            if (prevTotal > 0) {
                const changeVal = ((currentTotal - prevTotal) / prevTotal * 100);
                change = (changeVal >= 0 ? '↑ ' : '↓ ') + Math.abs(changeVal).toFixed(1) + '%';
            }
        }

        // Revenue from CSV
        let revenueRaw = data.revenue || '$0.00';
        const revenue = revenueRaw.startsWith('≈') ? revenueRaw : '≈' + revenueRaw;

        return {
            period: period,
            diamonds: diamonds,
            usd: revenue,
            bonus: data.bonusStr,
            bonusRaw: data.bonus || 0,
            tier: data.tier ?? null,
            days: (daysHist[index - atOffset] ?? -1),
            hours: (hoursHist[index - atOffset] ?? -1),
            change: change
        };
    });

    historyPeriods = periodsOut;
    historyRowsData = rows;
    historyTrends = trends;

    // Earnings History shows completed months only — every bonus here is final,
    // so it always renders gold and is never greyed out or marked "est.".

    // Filter out months with no data (newer creators won't have all 6 months),
    // but keep each rendered row's true index (into rows/trends arrays) for the click handler.
    const histList = rows.map((r, index) => ({ r, index })).filter(({ r }) => r.diamonds > 0);
    if (allTimeOverride) histList.reverse(); // long all-time list reads newest first
    document.getElementById('historyTableBody').innerHTML = histList.map(({ r, index }) => {
        const isChange = r.change !== '--';
        const changeClass = isChange ? (r.change.includes('↑') ? 'up' : 'down') : '';
        const changeIcon = isChange ? (r.change.includes('↑') ? 'fa-arrow-up' : 'fa-arrow-down') : '';
        const changeText = isChange ? r.change.replace(/[↑↓] /, '') : '--';

        return `
            <tr class="history-row-clickable" data-month-index="${index}" onclick="openMonthDetail(${index})">
                <td><strong>${r.period}</strong></td>
                <td>${formatNumber(r.diamonds)} 💎</td>
                <td style="color: var(--success);">${r.usd}</td>
                <td style="color: #ffd700;">${r.bonus === '--' ? '--' : r.bonus}</td>
                <td>
                    ${isChange ? `
                        <span class="trend-indicator ${changeClass}">
                            <i class="fas ${changeIcon}"></i> ${changeText}
                        </span>
                    ` : '--'}
                </td>
            </tr>
        `;
    }).join('');
}

function formatChangeBadge(change) {
    if (change === '--') return '--';
    const changeClass = change.includes('↑') ? 'up' : 'down';
    const changeIcon = change.includes('↑') ? 'fa-arrow-up' : 'fa-arrow-down';
    const changeText = change.replace(/[↑↓] /, '');
    return `
        <span class="trend-indicator ${changeClass}">
            <i class="fas ${changeIcon}"></i> ${changeText}
        </span>
    `;
}

function getRankForMonth(username, monthIndex) {
    if (!username) return null;
    // Rows prepended by the all-time override predate the trends window — no rank data.
    monthIndex = monthIndex - (historyIndexOffset || 0);
    if (monthIndex < 0) return null;

    // Firestore path — creatorTrends only holds this one creator (the public
    // multi-creator trends fetch is skipped), so a cross-creator sort here
    // would always return #1. The migration embeds a precomputed rankByMonth
    // array (aligned to the trends months[] array) on the creator's own doc —
    // use that directly instead.
    // overallRank is only set on embedded Firestore docs — use it as the path marker.
    // On the Firestore path we have NO cross-creator trends, so never fall through to
    // the sort below (it would return a false #1); return the precomputed rank or null.
    if (myData && myData.overallRank != null && (myData.username || '').toLowerCase() === username.toLowerCase()) {
        const rank = Array.isArray(myData.rankByMonth) ? myData.rankByMonth[monthIndex] : null;
        return (rank === undefined || rank === null) ? null : rank;
    }

    const usernameLower = username.toLowerCase();
    const ranked = Object.values(creatorTrends)
        .map(c => ({ username: c.username, diamonds: (c.diamondsHistory && c.diamondsHistory[monthIndex]) || 0 }))
        .sort((a, b) => b.diamonds - a.diamonds);
    const idx = ranked.findIndex(c => (c.username || '').toLowerCase() === usernameLower);
    return idx === -1 ? null : idx + 1;
}

function openMonthDetail(index) {
    const row = historyRowsData[index];
    if (!row) return;

    document.getElementById('monthDetailTitle').innerHTML = `<i class="fas fa-calendar-check"></i> ${row.period}`;
    document.getElementById('monthDetailDiamonds').textContent = formatNumber(row.diamonds) + ' 💎';

    const rank = getRankForMonth(myData.username, index);
    document.getElementById('monthDetailRank').textContent = rank ? ('#' + rank) : '--';

    document.getElementById('monthDetailTier').textContent = (row.tier && row.tier > 0) ? 'Tier ' + row.tier : 'No Tier';
    document.getElementById('monthDetailUsd').textContent = row.usd;
    const bonusDetailEl = document.getElementById('monthDetailBonus');
    // Completed months only — bonus is always final (gold), never an estimate.
    bonusDetailEl.textContent = row.bonus === '--' ? '--' : row.bonus;
    bonusDetailEl.style.color = '#ffd700';
    bonusDetailEl.title = '';
    document.getElementById('monthDetailChange').innerHTML = formatChangeBadge(row.change);

    renderMonthAchievements(index);

    document.getElementById('monthDetailModal').classList.add('active');
}

function closeMonthDetail() {
    document.getElementById('monthDetailModal').classList.remove('active');
}

const MONTH_ACHIEVEMENT_DEFS = [
    { name: 'Million Diamond Club', icon: '💎', desc: '1M+ diamonds' },
    { name: 'Stream Master', icon: '📺', desc: '22+ days streamed' },
    { name: 'Reward King', icon: '💰', desc: 'Earned a bonus' },
    { name: 'Hour Crusher', icon: '⏰', desc: '90+ hours' },
    { name: 'Growth Star', icon: '🌟', desc: 'Ranked up tier' },
    { name: 'Top 10', icon: '👑', desc: 'Reached top 10' }
];

function renderMonthAchievements(index) {
    const container = document.getElementById('monthAchievementsStrip');
    const row = historyRowsData[index];
    if (!row) return;

    const prevTier = index > 0 ? (historyRowsData[index - 1]?.tier || 0) : 0;
    const curTier = row.tier || 0;
    const tierUp = prevTier > 0 && curTier > prevTier;
    const rank = getRankForMonth(myData.username, index);
    // Growth Star: tier went up vs the previous month. (Rank movement was tried and
    // rejected — among ~1,400 creators it lit 35% of all months, i.e. noise.)
    const grew = tierUp;

    const unlocked = [
        row.diamonds >= 1000000,            // Million Diamond Club
        (row.days ?? -1) >= 22,             // Stream Master  (days-based)
        (row.bonusRaw || 0) > 0,            // Reward King
        (row.hours ?? -1) >= 90,            // Hour Crusher   (hours-based)
        grew,                               // Growth Star (tier up or rank up)
        rank !== null && rank <= 10         // Top 10
    ];

    // Stream Master (index 1) and Hour Crusher (index 3) come from per-month stream stats.
    // Some past months predate our stream-stat history — for those, show a neutral "not
    // recorded" state rather than "locked", so an active month never looks like a failure.
    const missing = v => v === undefined || v === null || v === -1;
    const noData = [false, missing(row.days), false, missing(row.hours), false, false];

    const tiles = MONTH_ACHIEVEMENT_DEFS.map((a, i) => {
        const state = noData[i] ? 'nodata' : (unlocked[i] ? 'unlocked' : 'locked');
        const title = noData[i] ? `${a.name} — stream stats not recorded for this month` : a.desc;
        return `
        <div class="mini-achievement ${state}" title="${title}">
            <span class="mini-achievement-icon">${a.icon}</span>
            <span class="mini-achievement-name">${a.name}</span>
        </div>`;
    }).join('');

    const note = noData.some(Boolean)
        ? `<div class="mini-achievement-note">📊 Days &amp; hours weren't recorded for this month yet</div>`
        : '';
    container.innerHTML = tiles + note;
}

function updateScoreAndLevels() {
    // Score from Google Sheets column AG (0-100)
    const score = myData.score || 0;
    console.log('DEBUG - Creator ID:', myData.creatorId, 'Score:', score, 'from myData.score');

    // Rank check: bonus requires rank Same or Up (not Down)
    const tierStatusRaw = (myData.tierStatus || '').toLowerCase().trim();
    const rankOk = tierStatusRaw === '' || tierStatusRaw === '-' ||
                   tierStatusRaw.includes('same') || tierStatusRaw.includes('up') ||
                   tierStatusRaw.includes('maintained');

    // Update Score Badge
    const scoreBadgeEl = document.getElementById('scoreBadge');
    if (scoreBadgeEl) {
        if (score >= 90 && rankOk) {
            scoreBadgeEl.className = 'score-badge bonus-masters';
            scoreBadgeEl.innerHTML = `<span class="badge-score-num">Score: ${score}</span><span class="badge-score-label">Cash Bonus + Rank Boost</span>`;
        } else if (score >= 70 && rankOk) {
            scoreBadgeEl.className = 'score-badge bonus-pros';
            scoreBadgeEl.innerHTML = `<span class="badge-score-num">Score: ${score}</span><span class="badge-score-label">Cash Bonus Unlocked</span>`;
        } else if (score >= 70 && !rankOk) {
            scoreBadgeEl.className = 'score-badge bonus-pros';
            scoreBadgeEl.innerHTML = `<span class="badge-score-num">Score: ${score}</span><span class="badge-score-label">Need Rank Same or Up</span>`;
        } else {
            scoreBadgeEl.className = 'score-badge';
            scoreBadgeEl.textContent = `Score: ${score}`;
        }
    }
    
    if (window.renderScoreNudge) window.renderScoreNudge(score, 'us');

    // Score Segmented Bar - 100 segments, fill based on score
    // Score 86 = 86 segments filled, Score 100 = 100 segments filled
    const segmentsContainer = document.getElementById('scoreSegments');
    if (segmentsContainer) {
        // Generate 100 segments if not already generated
        if (segmentsContainer.children.length === 0) {
            for (let i = 0; i < 100; i++) {
                const segment = document.createElement('div');
                segment.className = 'score-segment';
                segmentsContainer.appendChild(segment);
            }
        }
        
        // Fill segments based on score
        const filledCount = Math.min(100, Math.max(0, Math.round(score)));
        const segments = segmentsContainer.querySelectorAll('.score-segment');
        segments.forEach((seg, index) => {
            if (index < filledCount) {
                seg.classList.add('filled');
            } else {
                seg.classList.remove('filled');
            }
        });
    }
    
    // Dynamic tier badge logic — only show ONE fancy badge at a time
    const prosItem = document.getElementById('prosScaleItem');
    const mastersItem = document.getElementById('mastersScaleItem');

    if (prosItem) {
        if (score > 70 && score <= 90) {
            // Show gold PROS badge
            prosItem.innerHTML = `<div class="tier-badge badge-pros"><span class="badge-num">70</span><span class="badge-label">PROS</span></div>`;
        } else {
            // Normal text
            prosItem.innerHTML = `<span class="scale-num">70</span><span class="scale-tier tier-pros">PROS</span>`;
        }
    }

    if (mastersItem) {
        if (score > 90) {
            // Show red MASTERS badge
            mastersItem.innerHTML = `<div class="tier-badge badge-masters"><span class="badge-num">90</span><span class="badge-label">MASTERS</span></div>`;
        } else {
            // Normal text
            mastersItem.innerHTML = `<span class="scale-num">90</span><span class="scale-tier tier-masters">MASTERS</span>`;
        }
    }

    console.log(`DEBUG - Score: ${score}, Segments filled: ${Math.round(score)}`);

    // Current Score Reward
    const rewardTiers = [
        { min: 95, reward: 450 },
        { min: 90, reward: 300 },
        { min: 85, reward: 200 },
        { min: 80, reward: 100 },
        { min: 75, reward: 75 },
        { min: 70, reward: 75 },
        { min: 0, reward: 0 }
    ];
    
    // Score reward display removed - only showing score bar now
    
    // Score Breakdown
    const threeMonthDiamonds = (myData.diamonds || 0) + (myData.diamondsLastMonth || 0) + (myData.diamondsTwoMonthsAgo || 0);
    const growth = parseFloat(myData.growthPercent) || 0;
    
    // Activity Level based on Column E (Level 0-5)
    const level = myData.level;
    let activityLevel = '--';
    let activityColor = '#888';
    
    if (level === -1 || level === '-1') {
        activityLevel = '--';
        activityColor = '#888';
    } else if (parseInt(level) === 0) {
        activityLevel = 'Low';
        activityColor = '#60a5fa';
    } else if (parseInt(level) >= 1 && parseInt(level) <= 2) {
        activityLevel = 'Good';
        activityColor = '#4ade80';
    } else if (parseInt(level) >= 3) {
        activityLevel = 'Great';
        activityColor = '#00d4ff';
    }
    
    const activityEl = document.getElementById('scoreActivity');
    activityEl.textContent = activityLevel;
    activityEl.style.color = activityColor;
    document.getElementById('scoreDiamonds').textContent = formatNumber(threeMonthDiamonds);
    // Rank Change - Column Y (Tier Status: Up/Down)
    const tierStatus = myData.tierStatus || '';
    const rankChangeEl = document.getElementById('rankChange');
    
    if (tierStatus.toLowerCase().includes('up')) {
        rankChangeEl.textContent = '⬆ Tier Up';
        rankChangeEl.style.color = '#00ff88'; // Green
    } else if (tierStatus.toLowerCase().includes('down')) {
        rankChangeEl.textContent = '⬇ Tier Down';
        rankChangeEl.style.color = '#ff0044'; // Red
    } else {
        rankChangeEl.textContent = '➡ Tier Same';
        rankChangeEl.style.color = '#888';
    }
    
    // Activity Level Visual - DEBUG
    console.log('DEBUG - Activity Level data:', myData.level, 'Raw:', myData._levelRaw, 'Header:', myData._levelHeader);
    
    // Use level from CSV column E
    // Handle: -1=blank, 0=starter, 1-5=actual levels
    let currentLevelDisplay = '--';
    let currentLevelNum = null;
    
    if (myData.level === -1 || myData.level === '-1') {
        // Blank level - show '--'
        currentLevelDisplay = '--';
        currentLevelNum = null;
    } else {
        // Has a value (including 0)
        currentLevelNum = parseInt(myData.level);
        currentLevelDisplay = currentLevelNum.toString();
    }
    
    console.log('DEBUG - Parsed currentLevel:', currentLevelNum, 'Display:', currentLevelDisplay, 'for creator:', myData.username);
    
    document.getElementById('currentLevelBadge').textContent = `Level ${currentLevelDisplay}`;
    
    // Update level steps
    document.querySelectorAll('.level-step').forEach(step => {
        const levelNum = parseInt(step.dataset.level);
        step.classList.remove('completed', 'current');
        if (currentLevelNum !== null && currentLevelNum > 0 && levelNum < currentLevelNum) {
            step.classList.add('completed');
        } else if (levelNum === currentLevelNum) {
            // Highlight current level (including 0)
            step.classList.add('current');
        }
    });
    
    // Current progress toward CURRENT level goal (not next level)
    // Matching the HTML display requirements
    // TikTok Activity Level thresholds — updated per TikTok's tier-requirement change
    // effective 2026-07-01. Levels 0-1 unchanged. Level 2 days 11->12; hours for
    // levels 2-5 increased (days unchanged for levels 3-5). Keep in sync with
    // TOOLTIPS.activity and the .level-req labels in creator-dashboard.html.
    const levelReqs = [
        { level: 0, days: 7, hours: 15 },
        { level: 1, days: 8, hours: 20 },
        { level: 2, days: 12, hours: 35 },
        { level: 3, days: 15, hours: 50 },
        { level: 4, days: 18, hours: 70 },
        { level: 5, days: 22, hours: 90 }
    ];
    
    // Activity Level uses activityDaysGoal (column O) and activityHoursGoal (column R)
    const currentDays = myData.validLiveDays || 0;
    const currentHours = myData.hours || 0;
    const daysGoal = myData.activityDaysGoal || myData.daysGoal || 0;
    const hoursGoal = myData.activityHoursGoal || myData.hoursGoal || 0;
    
    // Check if at max level (Level 5) - remove "/0" display
    const isMaxLevel = myData.level === '5' || myData.level === 5;
    
    if (isMaxLevel && daysGoal === 0) {
        document.getElementById('daysStreamed').textContent = `${currentDays} days`;
    } else {
        document.getElementById('daysStreamed').textContent = `${currentDays} / ${daysGoal} days`;
    }

    if (isMaxLevel && hoursGoal === 0) {
        document.getElementById('hoursStreamedLevel').textContent = `${currentHours.toFixed(0)} hrs`;
    } else {
        document.getElementById('hoursStreamedLevel').textContent = `${currentHours.toFixed(0)} / ${hoursGoal} hrs`;
    }
    
    document.getElementById('daysFill').style.width = `${daysGoal > 0 ? Math.min(100, (currentDays / daysGoal) * 100) : 0}%`;
    document.getElementById('hoursFillLevel').style.width = `${hoursGoal > 0 ? Math.min(100, (currentHours / hoursGoal) * 100) : 0}%`;
    
    // Revenue Streams - show diamonds
    const diamonds = myData.diamonds || 0;
    // Update Dollars display (main value - using estRev from column AM)
    const diamondRevenueUSDEl = document.getElementById('diamondRevenueUSD');
    if (diamondRevenueUSDEl) {
        const estRev = myData.estRev || 0;
        console.log('DEBUG - estRev value:', estRev, 'from myData:', myData.username);
        diamondRevenueUSDEl.textContent = '≈ $' + Math.round(estRev).toLocaleString('en-US');
    }
    
    // Update diamonds as note on right side (matching Cash Bonus layout)
    const diamondRevenueEl = document.getElementById('diamondRevenue');
    if (diamondRevenueEl) {
        diamondRevenueEl.textContent = formatNumber(diamonds) + ' 💎';
        diamondRevenueEl.style.color = '#00d4ff';
        diamondRevenueEl.style.fontSize = '12px';
    }
    
    // PRO BONUS CALCULATION
    // Qualification: Score >= 70 AND Tier maintained (same) or up
    const proBonusBadge = document.getElementById('proBonusBadge');
    const scoreSection = document.querySelector('.score-section');
    
    console.log('DEBUG PRO BONUS - Badge found:', !!proBonusBadge, 'Score section found:', !!scoreSection);
    
    if (proBonusBadge) {
        // Remove old badge if exists (for backward compatibility)
        const oldBadge = document.querySelector('.pro-bonus-badge');
        if (oldBadge && oldBadge !== proBonusBadge) {
            oldBadge.remove();
        }
        const scoreValue = parseInt(myData.score) || 0;
        const tierStatusRaw = myData.tierStatus || '';
        const tierStatusValue = tierStatusRaw.toLowerCase().trim();
        const currentDiamonds = parseInt(myData.diamonds) || 0;
        
        console.log('DEBUG PRO BONUS - Score:', scoreValue, 'Tier Status Raw:', tierStatusRaw, 'Tier Status Lower:', tierStatusValue, 'Diamonds:', currentDiamonds);
        
        // Check qualification: Score >= 70 AND (tier same or up)
        // Treat blank, '-', or 'same' as maintained (qualified)
        const scoreQualified = scoreValue >= 70;
        const tierQualified = tierStatusValue === '' || 
                              tierStatusValue === '-' || 
                              tierStatusValue.includes('same') || 
                              tierStatusValue.includes('up') || 
                              tierStatusValue.includes('maintained');
        const qualifiesForPro = scoreQualified && tierQualified;
        
        console.log('DEBUG PRO BONUS - Score Qualified:', scoreQualified, 'Tier Qualified:', tierQualified, 'Overall:', qualifiesForPro);
        
        if (qualifiesForPro) {
            // Show Pro Bonus badge
            proBonusBadge.style.display = 'flex';
            console.log('DEBUG PRO BONUS - Badge DISPLAYED');
            
            // Add halo effect to score section
            if (scoreSection) {
                scoreSection.classList.add('pro-active');
                console.log('DEBUG PRO BONUS - Halo effect ADDED');
            }
            
            // Use real Pro Bonus from column AO (Rewards Month)
            const cashBonus = parseFloat(myData.rewardsMonth?.replace(/[$,]/g, '')) || 0;
            console.log('PRO BONUS UNLOCKED - Score:', scoreValue, 'Bonus: $' + cashBonus.toFixed(2));
        } else {
            // Hide Pro Bonus badge
            proBonusBadge.style.display = 'none';
            console.log('DEBUG PRO BONUS - Badge HIDDEN (not qualified)');
            
            // Remove halo effect
            if (scoreSection) {
                scoreSection.classList.remove('pro-active');
            }
            
            console.log('PRO BONUS NOT QUALIFIED - Score:', scoreValue, 'Tier Status:', tierStatusValue, 'Need score>=70 AND tier same/up');
        }
    } else {
        console.error('DEBUG PRO BONUS - proBonusBadge element NOT FOUND in DOM');
    }
    
    // Hide the separate proBonusBadge — info now lives in the score badge pill
    const proBonusBadgeEl = document.getElementById('proBonusBadge');
    if (proBonusBadgeEl) proBonusBadgeEl.style.display = 'none';

    // Update Pro Bonus in Revenue Streams section
    const proBonusRevenueValue = document.getElementById('proBonusRevenueValue');
    const proBonusRevenueNote = document.getElementById('proBonusRevenueNote');
    const proBonusRevenueItem = document.getElementById('proBonusRevenueItem');

    if (proBonusRevenueValue && proBonusRevenueNote) {
        const scoreValue = parseInt(myData.score) || 0;
        const tsr = (myData.tierStatus || '').toLowerCase().trim();
        const rankQualified = tsr === '' || tsr === '-' ||
                              tsr.includes('same') || tsr.includes('up') || tsr.includes('maintained');

        // 3-stage Agency Cash Bonus logic:
        //   Score < 70              -> "Need Score 70+"  + badge "{score}/70 Score"
        //   Score 70+ & tier down   -> "Need Tier Same/Up" + badge "Tier Down"
        //   Score 70+ & tier same/up-> dollar amount       + badge "Must Maintain 70+"
        if (scoreValue >= 70 && rankQualified) {
            // Stage 3 — Qualified: show bonus dollar amount in gold
            const cashBonus = parseFloat(myData.bonus?.replace(/[$,]/g, '')) || 0;
            proBonusRevenueValue.textContent = '$' + Math.round(cashBonus).toLocaleString('en-US');
            proBonusRevenueValue.style.color = '#ffd700';
            proBonusRevenueValue.classList.remove('is-text'); // money — keep full size
            proBonusRevenueNote.textContent = 'Must Maintain 70+';
            if (proBonusRevenueItem) proBonusRevenueItem.classList.add('pro-revenue-active');

            if (scoreSection) {
                if (scoreValue >= 90) {
                    scoreSection.classList.add('masters-active');
                    scoreSection.classList.remove('pro-active');
                } else {
                    scoreSection.classList.remove('masters-active');
                }
            }
        } else if (scoreValue >= 70 && !rankQualified) {
            // Stage 2 — Score qualified but tier dropped: must recover tier to earn the bonus
            proBonusRevenueValue.textContent = 'Need Tier Same/Up';
            proBonusRevenueValue.style.color = '#888';
            proBonusRevenueValue.classList.add('is-text'); // status text — shrink to one line
            proBonusRevenueNote.textContent = 'Tier Down';
            if (proBonusRevenueItem) proBonusRevenueItem.classList.remove('pro-revenue-active');

            if (scoreSection) {
                scoreSection.classList.remove('masters-active');
            }
        } else {
            // Stage 1 — Score below 70: show progress toward the 70 threshold
            proBonusRevenueValue.textContent = 'Need Score 70+';
            proBonusRevenueValue.style.color = '#888';
            proBonusRevenueValue.classList.add('is-text'); // status text — shrink to one line
            proBonusRevenueNote.textContent = scoreValue + '/70 Score';
            if (proBonusRevenueItem) proBonusRevenueItem.classList.remove('pro-revenue-active');

            if (scoreSection) {
                scoreSection.classList.remove('masters-active');
            }
        }
    }
}

// Global variable to store detailed rewards
let detailedRewardsData = {};

// Discord channel links for events
const eventDiscordLinks = {
    'Royal Rumble': 'https://discord.com/channels/958221101182382130/1088940490847690762',
    'Music Cypher': 'https://discord.com/channels/958221101182382130/1376985833327951872',
    'Music Match-Up': 'https://discord.com/channels/958221101182382130/1376985833327951872',
    'Sunday Knockout': 'https://discord.com/channels/958221101182382130/1088940490847690762',
    'Stage Takeover': 'https://discord.com/channels/958221101182382130/1376985833327951872',
    'Monthly Award': 'https://discord.com/channels/958221101182382130/1376985833327951872'
};

function updateAwards() {
    console.log('🔥 UPDATE_AWARDS_v202503091555 RUNNING');
    const username = myData.username?.toLowerCase();
    const ledgerRows = [];
    
    console.log('🔥 Checking rewards for:', username);
    console.log('🔥 detailedRewardsData keys:', Object.keys(detailedRewardsData || {}).slice(0, 5));
    
    // Use detailed rewards from rewards-history.csv
    // LEDGER FORMAT: Last 5 reward events
    // SAME row when both + and - exist: +GREEN / -RED
    if (detailedRewardsData && username && detailedRewardsData[username]) {
        const myDetailedRewards = detailedRewardsData[username];
        
        // Parse numbers - handle negative values in minus column
        const parseNum = (str) => {
            if (!str || str === '') return 0;
            return parseInt(str.toString().replace(/,/g, '')) || 0;
        };
        
        // Group by unique events (type + date combination)
        const eventMap = new Map();
        
        console.log('DEBUG updateAwards - Loading rewards for', username);
        console.log('DEBUG updateAwards - Raw rewards count:', myDetailedRewards.length);
        console.log('DEBUG updateAwards - Sample raw data:', myDetailedRewards.slice(0, 3));
        
        myDetailedRewards.forEach(r => {
            const eventKey = `${r.type}|${r.date}`;
            
            if (!eventMap.has(eventKey)) {
                // Parse M/D/YYYY format properly
                let parsedDate;
                if (r.date.includes('/')) {
                    const parts = r.date.split('/');
                    if (parts.length === 3) {
                        // M/D/YYYY -> YYYY-MM-DD for reliable parsing
                        parsedDate = new Date(`${parts[2]}-${parts[0].padStart(2,'0')}-${parts[1].padStart(2,'0')}`);
                    } else {
                        parsedDate = new Date(r.date);
                    }
                } else {
                    parsedDate = new Date(r.date);
                }
                console.log('DEBUG - Parsing date:', r.date, '->', parsedDate, 'Valid:', !isNaN(parsedDate));
                eventMap.set(eventKey, {
                    type: r.type,
                    date: r.date,
                    dateObj: parsedDate,
                    icon: r.icon || '🏆',
                    totalPlus: 0,
                    totalMinus: 0
                });
            }
            
            const event = eventMap.get(eventKey);
            const plusVal = parseNum(r.plus);
            // Minus column has negative numbers like -2000, so we take absolute value
            const minusVal = Math.abs(parseNum(r.minus));
            
            console.log('DEBUG - Event:', event.type, 'Plus:', plusVal, 'Minus:', minusVal, 'Raw minus:', r.minus);
            
            event.totalPlus += plusVal;
            event.totalMinus += minusVal;
        });
        
        // Convert to array and filter out invalid dates
        const events = Array.from(eventMap.values()).filter(e => !isNaN(e.dateObj));
        console.log('DEBUG - Valid events count:', events.length);
        
        // Sort by date (newest first)
        events.sort((a, b) => b.dateObj - a.dateObj);
        console.log('DEBUG - Sorted events:', events.slice(0, 5).map(e => ({type: e.type, date: e.date, dateObj: e.dateObj})));
        
        // Take last 5 unique events
        const recentEvents = events.slice(0, 5);
        
        // Build rows - SAME row when both +Plus and -Minus exist
        recentEvents.forEach(event => {
            // Make event title clickable if Discord link exists
            const discordLink = eventDiscordLinks[event.type];
            const titleDisplay = discordLink 
                ? `<a href="${discordLink}" target="_blank" class="award-title-link" title="Open ${event.type} in Discord">${event.type}</a>`
                : `<div class="award-title">${event.type}</div>`;
            
            // Format amount: SAME row when both exist
            let amountDisplay = '';
            if (event.totalPlus > 0 && event.totalMinus > 0) {
                // Both exist - show on same line: +GREEN / -RED
                amountDisplay = `<span style="color: var(--success);">+${formatNumberPlain(event.totalPlus)}</span> / <span style="color: var(--danger);">-${formatNumberPlain(event.totalMinus)}</span>`;
            } else if (event.totalPlus > 0) {
                // Only Plus
                amountDisplay = `<span style="color: var(--success);">+${formatNumberPlain(event.totalPlus)}</span>`;
            } else if (event.totalMinus > 0) {
                // Only Minus
                amountDisplay = `<span style="color: var(--danger);">-${formatNumberPlain(event.totalMinus)}</span>`;
            }
            
            ledgerRows.push({
                icon: event.icon,
                title: titleDisplay,
                date: event.date,
                amount: amountDisplay,
                dateObj: event.dateObj
            });
        });
        
        // Sort all rows by date (newest first)
        ledgerRows.sort((a, b) => b.dateObj - a.dateObj);
    }
    
    console.log('DEBUG - ledgerRows count:', ledgerRows.length);
    console.log('DEBUG - ledgerRows sample:', ledgerRows.slice(0, 3));
    
    // Default message if no rewards
    if (ledgerRows.length === 0) {
        document.getElementById('awardsList').innerHTML = `
            <div class="award-item">
                <div class="award-icon">⭐</div>
                <div class="award-content">
                    <div class="award-title">Keep streaming to earn rewards!</div>
                </div>
            </div>
        `;
        return;
    }
    
    // DEBUG: Check what's about to be displayed
    console.log('DEBUG - About to display', ledgerRows.length, 'rows');
    console.log('DEBUG - First row to display:', ledgerRows[0]);
    console.log('DEBUG - awardsList element:', document.getElementById('awardsList'));
    
    // Display all rows
    document.getElementById('awardsList').innerHTML = ledgerRows.map(row => `
        <div class="award-item">
            <div class="award-icon">${row.icon}</div>
            <div class="award-content">
                ${row.title}
                <div class="award-date">${row.date}</div>
            </div>
            <div class="award-ledger">
                ${row.amount}
            </div>
        </div>
    `).join('');
}

// ===== SETTINGS FUNCTIONS =====

function openSettings() {
    const modal = document.getElementById('settingsModal');
    modal.classList.add('active');
    loadSettings();
}

function closeSettings() {
    const modal = document.getElementById('settingsModal');
    modal.classList.remove('active');
}

function loadSettings() {
    const settings = JSON.parse(localStorage.getItem('creator_settings') || '{}');
    const user = JSON.parse(localStorage.getItem('taboost_user') || '{}');
    
    // Show admin section for admins
    if (user.role === 'admin') {
        const adminSection = document.getElementById('adminSection');
        if (adminSection) adminSection.style.display = 'block';
    }
    
    // Data Source
    const savedUrl = localStorage.getItem('taboost_sheet_url') || '';
    const sheetUrlInput = document.getElementById('settingSheetUrl');
    if (sheetUrlInput) sheetUrlInput.value = savedUrl;
    
    // Profile
    document.getElementById('settingDisplayName').value = settings.displayName || myData.username || '';
    document.getElementById('settingEmail').value = settings.email || '';
    
    // Notifications
    document.getElementById('toggleEmail').checked = settings.emailNotifications !== false;
    document.getElementById('togglePush').checked = settings.pushNotifications === true;
    document.getElementById('toggleWeekly').checked = settings.weeklyReports !== false;
    document.getElementById('toggleSounds').checked = settings.alertSounds !== false;
    
    // Appearance
    document.getElementById('settingTheme').value = settings.theme || 'dark';
    document.getElementById('settingLayout').value = settings.layout || 'grid';
    document.getElementById('settingItemsPerPage').value = settings.itemsPerPage || '50';
    
    // Security
    document.getElementById('toggle2FA').checked = settings.twoFAEnabled === true;
    document.getElementById('setup2FA').style.display = settings.twoFAEnabled ? 'none' : 'none';
}

function saveSheetUrl() {
    const url = document.getElementById('settingSheetUrl').value.trim();
    if (!url) {
        alert('Please enter a valid Google Sheets CSV URL');
        return;
    }
    
    localStorage.setItem('taboost_sheet_url', url);
    
    // Update the data service
    if (typeof taboostData !== 'undefined') {
        taboostData.setSheetUrl(url);
    }
    
    alert('Data source updated! Refresh the page to load from the new source.');
}

function saveProfileSettings() {
    const settings = JSON.parse(localStorage.getItem('creator_settings') || '{}');
    settings.displayName = document.getElementById('settingDisplayName').value;
    settings.email = document.getElementById('settingEmail').value;
    
    localStorage.setItem('creator_settings', JSON.stringify(settings));
    alert('Profile settings saved!');
}

function updatePassword() {
    const currentPass = document.getElementById('settingCurrentPassword').value;
    const newPass = document.getElementById('settingNewPassword').value;
    const confirmPass = document.getElementById('settingConfirmPassword').value;
    
    if (!currentPass || !newPass || !confirmPass) {
        alert('Please fill in all password fields');
        return;
    }
    
    if (newPass !== confirmPass) {
        alert('New passwords do not match');
        return;
    }
    
    if (newPass.length < 8) {
        alert('Password must be at least 8 characters');
        return;
    }
    
    // Get current user
    const user = JSON.parse(localStorage.getItem('taboost_user') || '{}');
    const username = user.username?.toLowerCase();
    
    console.log('DEBUG UPDATE PASSWORD - User:', username, 'from myData:', myData?.username);
    
    if (!username) {
        alert('Error: User not found');
        return;
    }
    
    // Get stored passwords
    const storedPasswords = JSON.parse(localStorage.getItem('creator_passwords') || '{}');
    console.log('DEBUG UPDATE PASSWORD - Current stored passwords:', Object.keys(storedPasswords));
    
    const currentStoredPass = storedPasswords[username] || 'creator';
    
    // Verify current password
    if (currentPass !== currentStoredPass) {
        console.log('DEBUG UPDATE PASSWORD - Current pass mismatch. Entered:', currentPass, 'Expected:', currentStoredPass === 'creator' ? 'creator' : '***');
        alert('Current password is incorrect');
        return;
    }
    
    // Save new password for this specific creator
    storedPasswords[username] = newPass;
    localStorage.setItem('creator_passwords', JSON.stringify(storedPasswords));
    console.log('DEBUG UPDATE PASSWORD - Saved new password for:', username);
    
    alert('Password updated successfully! You will now use your new password to log in.');
    
    // Clear fields
    document.getElementById('settingCurrentPassword').value = '';
    document.getElementById('settingNewPassword').value = '';
    document.getElementById('settingConfirmPassword').value = '';
}

function toggle2FA() {
    const enabled = document.getElementById('toggle2FA').checked;
    const setupDiv = document.getElementById('setup2FA');
    
    if (enabled) {
        setupDiv.style.display = 'block';
    } else {
        setupDiv.style.display = 'none';
        const settings = JSON.parse(localStorage.getItem('creator_settings') || '{}');
        settings.twoFAEnabled = false;
        localStorage.setItem('creator_settings', JSON.stringify(settings));
        alert('Two-Factor Authentication disabled');
    }
}

function verify2FA() {
    const code = document.getElementById('setting2FACode').value;
    
    if (code.length !== 6) {
        alert('Please enter a 6-digit verification code');
        return;
    }
    
    // In production, this would verify with backend
    const settings = JSON.parse(localStorage.getItem('creator_settings') || '{}');
    settings.twoFAEnabled = true;
    localStorage.setItem('creator_settings', JSON.stringify(settings));
    
    document.getElementById('setup2FA').style.display = 'none';
    alert('Two-Factor Authentication enabled!');
}

// Save notification and appearance settings on change
document.addEventListener('change', function(e) {
    if (e.target.closest('.settings-modal')) {
        const settings = JSON.parse(localStorage.getItem('creator_settings') || '{}');
        
        // Notifications
        if (e.target.id === 'toggleEmail') settings.emailNotifications = e.target.checked;
        if (e.target.id === 'togglePush') settings.pushNotifications = e.target.checked;
        if (e.target.id === 'toggleWeekly') settings.weeklyReports = e.target.checked;
        if (e.target.id === 'toggleSounds') settings.alertSounds = e.target.checked;
        
        // Appearance
        if (e.target.id === 'settingTheme') settings.theme = e.target.value;
        if (e.target.id === 'settingLayout') settings.layout = e.target.value;
        if (e.target.id === 'settingItemsPerPage') settings.itemsPerPage = e.target.value;
        
        localStorage.setItem('creator_settings', JSON.stringify(settings));
    }
});

// ===== 3x3 ROLLING CALENDAR =====

function updateEventsCalendar() {
    // Use the new rolling calendar data
    const calendarData = typeof getRollingCalendarData === 'function' ? getRollingCalendarData() : 
                         (typeof rollingCalendar !== 'undefined' ? rollingCalendar : null);
    
    if (!calendarData) {
        console.log('Calendar data not available');
        return;
    }
    
    // Update date range header
    const weekEl = document.getElementById('calendarWeek');
    if (weekEl) {
        weekEl.textContent = calendarData.currentDateRange;
    }
    
    // Update TABOOST Campaign Banner
    const bannerEl = document.getElementById('taboostCampaignBanner');
    if (bannerEl && calendarData.taboostCampaigns && calendarData.taboostCampaigns.length > 0) {
        const campaign = calendarData.taboostCampaigns[0];
        const tagHtml = campaign.tagLink 
            ? `<a href="${campaign.tagLink}" target="_blank" class="campaign-tag" style="text-decoration: none; color: #fff;">${campaign.tag}</a>`
            : `<span class="campaign-tag">${campaign.tag}</span>`;
        const nameHtml = campaign.name ? `<span class="campaign-name">${campaign.name}</span>` : '';
        const statusHtml = campaign.status ? `<span class="campaign-status">${campaign.status}</span>` : '';
        bannerEl.innerHTML = `
            <div class="campaign-badge" style="background: ${campaign.color}20; border-color: ${campaign.color};">
                ${tagHtml}
                ${nameHtml}
                ${statusHtml}
            </div>
        `;
    }
    
    // Update 3x3 Rolling Calendar Grid
    const calendarEl = document.getElementById('weeklyCalendar');
    if (calendarEl && calendarData.days) {
        calendarEl.innerHTML = calendarData.days.map((day, index) => {
            const hasEvents = day.events && day.events.length > 0;
            const isToday = day.isToday;
            
            const eventsHtml = day.events.map(evt => {
                let eventClass = `calendar-event ${evt.type}`;
                if (evt.isMultiDay) {
                    eventClass += ' multiday';
                    if (evt.isStart) eventClass += ' multiday-start';
                    else if (evt.isEnd) eventClass += ' multiday-end';
                    else eventClass += ' multiday-middle';
                }
                
                return `
                    <div class="${eventClass}" style="${evt.color ? `border-left-color: ${evt.color}` : ''}">
                        ${evt.isMultiDay ? `<span class="event-status">${evt.time}</span>` : `<span class="event-time-badge">${evt.time}</span>`}
                        <span class="event-title-small">${evt.title}</span>
                    </div>
                `;
            }).join('');
            
            return `
                <div class="calendar-day ${hasEvents ? 'has-events' : ''} ${isToday ? 'is-today' : ''}">
                    <div class="day-header">
                        <span class="day-name">${isToday ? 'TODAY' : day.dayName}</span>
                        <span class="day-date">${day.date}</span>
                    </div>
                    <div class="day-events">
                        ${hasEvents ? eventsHtml : '<span class="no-event">-</span>'}
                    </div>
                </div>
            `;
        }).join('');
    }
    
    // Update TikTok Campaigns
    const tiktokEl = document.getElementById('tiktokCampaignsList');
    if (tiktokEl && calendarData.tiktokCampaigns) {
        tiktokEl.innerHTML = calendarData.tiktokCampaigns.map(camp => `
            <div class="tiktok-campaign-item">
                <i class="fas fa-music"></i>
                <div>
                    <span class="campaign-title">${camp.name}</span>
                    <span class="campaign-dates">${camp.dates}</span>
                </div>
            </div>
        `).join('');
    }
}
