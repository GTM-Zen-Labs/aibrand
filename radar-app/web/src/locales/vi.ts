import type { LocaleMessages } from "./en";

export const vi: LocaleMessages = {
  auth: {
    signInSubtitle: "Đăng nhập để sử dụng Radar Dashboard & Extension.",
    signUpSubtitle: "Tạo tài khoản để sử dụng Radar Dashboard & Extension.",
    configMissing:
      "Thiếu cấu hình Firebase. Hãy sao chép các biến VITE_FIREBASE_* vào radar-app/web/.env.local và khởi động lại Vite.",
    emailLabel: "Email",
    emailPlaceholder: "ban@example.com",
    passwordLabel: "Mật khẩu",
    processing: "Đang xử lý…",
    signInBtn: "Đăng nhập",
    signUpBtn: "Tạo tài khoản",
    hasAccount: "Đã có tài khoản?",
    noAccount: "Chưa có tài khoản?",
    switchToSignIn: "Đăng nhập",
    switchToSignUp: "Tạo tài khoản",
    checkingSession: "Đang kiểm tra phiên đăng nhập…",
    errors: {
      invalidEmail: "Địa chỉ email không hợp lệ.",
      invalidCredential: "Email hoặc mật khẩu không đúng.",
      emailInUse: "Email này đã được đăng ký.",
      weakPassword: "Mật khẩu phải có ít nhất 6 ký tự.",
      generic: "Xác thực thất bại.",
      notConfigured: "Firebase chưa được cấu hình. Hãy điền radar-app/web/.env.local."
    }
  },
  nav: {
    dashboard: "Bảng điều khiển",
    profiles: "Hồ sơ",
    logout: "Đăng xuất",
    language: "Ngôn ngữ"
  },
  header: {
    extIdPlaceholder: "Chrome Extension ID",
    connectPing: "Kết nối / Ping",
    extNotConnected: "Chưa kết nối",
    extConnected: "Đã kết nối",
    extReload: "Tải lại trang",
    dbChecking: "DB: đang kiểm tra…",
    dbOk: "DB: postgres OK",
    dbOffline: "DB: mất kết nối"
  },
  scan: {
    detectedLabel: "Tab & Hồ sơ phát hiện",
    autoDetectPending: "Chờ tự động phát hiện",
    detecting: "Đang phát hiện…",
    detectBtn: "↻ Phát hiện",
    openProfileHint: "mở trang cá nhân / đăng nhập",
    followingSuffix: "đang theo dõi",
    durationMin: "Thời lượng (phút)",
    autoEngage: "Tự động Thích & Theo dõi",
    startScan: "Bắt đầu quét",
    stop: "Dừng",
    detectFailed: "Không tìm thấy tab mạng xã hội",
    refreshReconnect: "Tải lại trang để kết nối lại"
  },
  profile: {
    urlLabel: "URL hồ sơ (quét danh sách theo dõi để xác định phong cách gốc)",
    urlPlaceholder: "https://www.tiktok.com/@username hoặc https://www.facebook.com/...",
    scanBtn: "Quét hồ sơ",
    savedProfiles: "Hồ sơ đã lưu",
    selectProfile: "Chọn hồ sơ…",
    idle: "Chờ",
    scanning: "Đang quét…",
    enterUrl: "Nhập URL hồ sơ",
    selectFirst: "Hãy chọn hoặc quét một hồ sơ trước",
    startingScan: "Đang bắt đầu quét hồ sơ…",
    styleLabel: "Phong cách hồ sơ (lưu để chấm điểm — chỉ đọc trên extension)",
    stylePlaceholder:
      "Chủ đề chính: ...\nSở thích liên quan: ...\nTông giọng / Vibe: ...\nNgôn ngữ: ...\nTránh: ...",
    saveStyle: "Lưu phong cách",
    followingPrivate: "Đang theo dõi: riêng tư / không hiển thị",
    followingNone: "Đang theo dõi: chưa thu thập được.",
    followingPrefix: "Đang theo dõi",
    moreSuffix: "khác",
    postsAnalyzed: "Bài viết đã phân tích",
    scannedPrefix: "Đã quét",
    savedPrefix: "Đã lưu",
    donePrefix: "Hoàn tất",
    failedPrefix: "Thất bại",
    postsWord: "bài viết",
    followingWord: "đang theo dõi"
  },
  checkpoint: {
    actionRequired: "Cần thao tác:",
    defaultMsg: "Phát hiện checkpoint hoặc yêu cầu đăng nhập trên tab mạng xã hội.",
    defaultRunMsg: "Phát hiện checkpoint. Mở tab để hoàn tất xác minh.",
    focusTab: "Mở tab",
    resumeScan: "Tiếp tục quét"
  },
  kpi: {
    runStatus: "Trạng thái",
    timeLeft: "Thời gian còn lại",
    capturedPosts: "Bài đã thu thập",
    likedFollowed: "Đã thích / Theo dõi",
    topOutlier: "Outlier cao nhất×"
  },
  posts: {
    title: "Bài viết đã thu thập",
    tabLiked: "Đã thích",
    tabFrames: "Lưới khung hình",
    tabOffTopic: "Ngoài chủ đề",
    tabFollowed: "Đã theo dõi",
    allRuns: "Tất cả lượt quét",
    refresh: "Làm mới",
    colPlatform: "Nền tảng",
    colAuthor: "Tác giả",
    colCaption: "Nội dung",
    colScore: "Điểm",
    colActions: "Hành động",
    colViews: "Lượt xem",
    colLikes: "Thích",
    colComments: "Bình luận",
    colShares: "Chia sẻ",
    colOutlier: "Outlier×",
    colLink: "Liên kết",
    open: "Mở",
    emptyDb: "Chưa có bài viết trong cơ sở dữ liệu. Hãy bắt đầu quét để lưu dữ liệu.",
    emptyLiked: "Chưa có bài viết đã thích.",
    emptyOffTopic: "Chưa có bài viết ngoài chủ đề.",
    emptyFollowed: "Chưa theo dõi tác giả nào.",
    emptyFrames: "Chưa chụp khung hình 3s nào."
  }
};
