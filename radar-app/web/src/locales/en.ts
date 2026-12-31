export const en = {
  auth: {
    signInSubtitle: "Sign in to access the Radar Dashboard & Extension.",
    signUpSubtitle: "Create an account to access the Radar Dashboard & Extension.",
    configMissing:
      "Firebase config missing. Copy VITE_FIREBASE_* values into radar-app/web/.env.local and restart Vite.",
    emailLabel: "Email",
    emailPlaceholder: "you@example.com",
    passwordLabel: "Password",
    processing: "Processing…",
    signInBtn: "Sign In",
    signUpBtn: "Create Account",
    hasAccount: "Already have an account?",
    noAccount: "Don't have an account?",
    switchToSignIn: "Sign in",
    switchToSignUp: "Create account",
    checkingSession: "Checking session…",
    errors: {
      invalidEmail: "Invalid email address.",
      invalidCredential: "Incorrect email or password.",
      emailInUse: "An account with this email already exists.",
      weakPassword: "Password must be at least 6 characters.",
      generic: "Authentication failed.",
      notConfigured: "Firebase is not configured. Populate radar-app/web/.env.local."
    }
  },
  nav: {
    dashboard: "Dashboard",
    profiles: "Profiles",
    logout: "Log out",
    language: "Language"
  },
  header: {
    extIdPlaceholder: "Chrome Extension ID",
    connectPing: "Connect / Ping",
    extNotConnected: "Not connected",
    extConnected: "Connected",
    extReload: "Reload page",
    dbChecking: "DB: checking…",
    dbOk: "DB: postgres OK",
    dbOffline: "DB: offline"
  },
  scan: {
    detectedLabel: "Detected Tab & Profile",
    autoDetectPending: "Auto-detect pending",
    detecting: "Detecting…",
    detectBtn: "↻ Detect",
    openProfileHint: "open profile / log in",
    followingSuffix: "following",
    durationMin: "Duration (min)",
    autoEngage: "Auto Like & Follow",
    startScan: "Start Scan",
    stop: "Stop",
    detectFailed: "Could not detect social tab",
    refreshReconnect: "Refresh page to reconnect"
  },
  profile: {
    urlLabel: "Profile URL (scan following to determine base style)",
    urlPlaceholder: "https://www.tiktok.com/@username or https://www.facebook.com/...",
    scanBtn: "Scan Profile",
    savedProfiles: "Saved Profiles",
    selectProfile: "Select profile…",
    idle: "Idle",
    scanning: "Scanning…",
    enterUrl: "Enter profile URL",
    selectFirst: "Select or scan a profile first",
    startingScan: "Starting profile scan…",
    styleLabel: "Profile Style (saved for scoring — read-only in extension)",
    stylePlaceholder:
      "Core topics: ...\nAdjacent interests: ...\nTone / Vibe: ...\nLanguages: ...\nAvoid: ...",
    saveStyle: "Save Style",
    followingPrivate: "Following: private / none visible",
    followingNone: "Following: none captured yet.",
    followingPrefix: "Following",
    moreSuffix: "more",
    postsAnalyzed: "Posts analyzed",
    scannedPrefix: "Scanned",
    savedPrefix: "Saved",
    donePrefix: "Done",
    failedPrefix: "Failed",
    postsWord: "posts",
    followingWord: "following"
  },
  checkpoint: {
    actionRequired: "Action required:",
    defaultMsg: "Checkpoint or login detected in your social tab.",
    defaultRunMsg: "Checkpoint detected. Focus the tab to complete verification.",
    focusTab: "Focus Tab",
    resumeScan: "Resume Scan"
  },
  kpi: {
    runStatus: "Run Status",
    timeLeft: "Time Left",
    capturedPosts: "Captured Posts",
    likedFollowed: "Liked / Followed",
    topOutlier: "Top Outlier×"
  },
  posts: {
    title: "Captured Posts",
    tabLiked: "Liked",
    tabFrames: "Frame Grid",
    tabOffTopic: "Off-topic",
    tabFollowed: "Followed",
    allRuns: "All runs",
    refresh: "Refresh",
    colPlatform: "Platform",
    colAuthor: "Author",
    colCaption: "Caption",
    colScore: "Score",
    colActions: "Actions",
    colViews: "Views",
    colLikes: "Likes",
    colComments: "Comments",
    colShares: "Shares",
    colOutlier: "Outlier×",
    colLink: "Link",
    open: "Open",
    emptyDb: "No posts in database yet. Start a scan to populate Postgres.",
    emptyLiked: "No liked posts yet.",
    emptyOffTopic: "No off-topic posts logged yet.",
    emptyFollowed: "No followed creators yet.",
    emptyFrames: "No 3s frames captured yet."
  }
};

export type LocaleMessages = typeof en;
