import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentJs = fs.readFileSync(path.join(__dirname, "../extension/dist/content.js"), "utf8");

function createHarness({
  hostname,
  pathname = "/",
  cookie = "",
  scripts = [],
  elementsById = {},
  selectors = {},
  selectorAll = {},
  fetchImpl = async () => ({ ok: false })
}) {
  let msgListener = null;
  const winListeners = {};
  const location = { hostname, pathname, origin: `https://${hostname}`, href: `https://${hostname}${pathname}` };
  const document = {
    cookie,
    scripts,
    body: { innerText: "", dispatchEvent: () => {} },
    getElementById: (id) => elementsById[id] || null,
    querySelector: (sel) => selectors[sel] || null,
    querySelectorAll: (sel) => selectorAll[sel] || []
  };
  const window = {
    innerHeight: 900,
    innerWidth: 1440,
    scrollBy: () => {},
    addEventListener: (type, fn) => {
      winListeners[type] = winListeners[type] || [];
      winListeners[type].push(fn);
    }
  };
  const sentMessages = [];
  const chrome = {
    runtime: {
      onMessage: { addListener: (fn) => { msgListener = fn; } },
      sendMessage: async (msg) => {
        sentMessages.push(msg);
        return {};
      }
    }
  };
  const context = vm.createContext({
    location,
    document,
    window,
    chrome,
    URL,
    console,
    setTimeout,
    clearTimeout,
    fetch: fetchImpl,
    getComputedStyle: () => ({ overflowY: "visible" }),
    KeyboardEvent: class {}
  });
  vm.runInContext(contentJs, context, { filename: "content.js" });
  assert.ok(msgListener, "onMessage listener registered");
  return {
    sentMessages,
    sendMessage: (msg) =>
      new Promise((resolve) => {
        msgListener(msg, {}, (r) => resolve(r));
      }),
    pingProfile: () => {
      let resp = null;
      msgListener({ type: "PING_CONTENT" }, {}, (r) => { resp = r; });
      assert.ok(resp && resp.ok, "PING_CONTENT responded ok");
      return resp.profile;
    },
    emitPageHook: (data) => {
      for (const fn of winListeners.message || []) {
        fn({ source: window, data: { source: "radar_page_hook", ...data } });
      }
    }
  };
}

function runDetect(opts) {
  return createHarness(opts).pingProfile();
}

const makeLink = (href, innerText = "") => ({
  getAttribute: (name) => (name === "href" ? href : ""),
  innerText
});

// 1. Facebook ignores friend links in nav/aria-label and uses CurrentUserInitialData
{
  const profile = runDetect({
    hostname: "www.facebook.com",
    scripts: [
      {
        textContent:
          'require("ServerJS").handle({"define":[["CurrentUserInitialData",[],{"ACCOUNT_ID":"1000999888777","USER_ID":"1000999888777","NAME":"My Name","SHORT_NAME":"Me"},270]]});'
      }
    ],
    selectors: {
      'a[aria-label*="Profile" i]': makeLink("https://www.facebook.com/friend.profile", "Friend"),
      'div[role="navigation"] a[href]': makeLink("https://www.facebook.com/profile.php?id=999", "Friend")
    }
  });
  assert.equal(profile.platform, "facebook");
  assert.equal(profile.handle, "1000999888777");
  assert.equal(profile.display_name, "My Name");
}

// 2. Facebook without CurrentUserInitialData falls back to c_user cookie (ignoring friend DOM links)
{
  const profile = runDetect({
    hostname: "www.facebook.com",
    cookie: "xs=abc; c_user=1000111222333",
    selectors: {
      'a[aria-label*="Profile" i]': makeLink("https://www.facebook.com/friend.profile", "Friend"),
      'div[role="navigation"] a[href]': makeLink("https://www.facebook.com/profile.php?id=999", "Friend")
    }
  });
  assert.equal(profile.platform, "facebook");
  assert.equal(profile.handle, "1000111222333");
}

// 3. Facebook logged out (USER_ID "0", no c_user cookie) returns empty handle despite friend links
{
  const profile = runDetect({
    hostname: "www.facebook.com",
    scripts: [
      {
        textContent:
          'require("ServerJS").handle({"define":[["CurrentUserInitialData",[],{"ACCOUNT_ID":"0","USER_ID":"0","NAME":""},270]]});'
      }
    ],
    selectors: {
      'a[aria-label*="Profile" i]': makeLink("https://www.facebook.com/friend.profile", "Friend"),
      'div[role="navigation"] a[href]': makeLink("https://www.facebook.com/profile.php?id=999", "Friend")
    }
  });
  assert.equal(profile.platform, "facebook");
  assert.equal(profile.handle, "");
}

// 4. TikTok viewing friend's profile prefers appUser over detailUser and pathname
{
  const profile = runDetect({
    hostname: "www.tiktok.com",
    pathname: "/@friend",
    elementsById: {
      __UNIVERSAL_DATA_FOR_REHYDRATION__: {
        textContent: JSON.stringify({
          __DEFAULT_SCOPE__: {
            "webapp.app-context": {
              user: { uniqueId: "me", nickName: "My Nick", secUid: "sec_me" }
            },
            "webapp.user-detail": {
              userInfo: {
                user: { uniqueId: "friend", nickName: "Friend Nick", signature: "Friend bio", secUid: "sec_friend" }
              }
            }
          }
        })
      }
    }
  });
  assert.equal(profile.platform, "tiktok");
  assert.equal(profile.handle, "me");
  assert.equal(profile.secUid, "sec_me");
  assert.equal(profile.bio, "");
}

// 5. TikTok without appUser uses nav-profile (not aria-label) and does not leak friend's detailUser
{
  const profile = runDetect({
    hostname: "www.tiktok.com",
    pathname: "/@friend",
    elementsById: {
      __UNIVERSAL_DATA_FOR_REHYDRATION__: {
        textContent: JSON.stringify({
          __DEFAULT_SCOPE__: {
            "webapp.user-detail": {
              userInfo: {
                user: { uniqueId: "friend", nickName: "Friend Nick", signature: "Friend bio", secUid: "sec_friend" }
              }
            }
          }
        })
      }
    },
    selectors: {
      'a[aria-label="friend profile"]': makeLink("/@friend", "Friend"),
      'a[data-e2e="nav-profile"]': makeLink("/@me", "Profile")
    }
  });
  assert.equal(profile.platform, "tiktok");
  assert.equal(profile.handle, "me");
  assert.equal(profile.bio, "");
  assert.equal(profile.secUid, "");
}

// 6. TikTok logged out on friend's profile does not fall back to pathname or detailUser
{
  const profile = runDetect({
    hostname: "www.tiktok.com",
    pathname: "/@friend",
    elementsById: {
      __UNIVERSAL_DATA_FOR_REHYDRATION__: {
        textContent: JSON.stringify({
          __DEFAULT_SCOPE__: {
            "webapp.user-detail": {
              userInfo: {
                user: { uniqueId: "friend", nickName: "Friend Nick", signature: "Friend bio", secUid: "sec_friend" }
              }
            }
          }
        })
      }
    }
  });
  assert.equal(profile.platform, "tiktok");
  assert.equal(profile.handle, "");
}

// 7. TikTok viewing own profile backfills bio and secUid from matching detailUser
{
  const profile = runDetect({
    hostname: "www.tiktok.com",
    pathname: "/@me",
    elementsById: {
      __UNIVERSAL_DATA_FOR_REHYDRATION__: {
        textContent: JSON.stringify({
          __DEFAULT_SCOPE__: {
            "webapp.app-context": {
              user: { uniqueId: "me" }
            },
            "webapp.user-detail": {
              userInfo: {
                user: { uniqueId: "me", nickName: "My Nick", signature: "My bio", secUid: "sec_me" }
              }
            }
          }
        })
      }
    }
  });
  assert.equal(profile.platform, "tiktok");
  assert.equal(profile.handle, "me");
  assert.equal(profile.display_name, "My Nick");
  assert.equal(profile.bio, "My bio");
  assert.equal(profile.secUid, "sec_me");
}

console.log("All 7 detectProfile assertions passed.");

// 8. Intercepted /api/user/list with wrong scene or friend secUid are ignored
{
  const h = createHarness({
    hostname: "www.tiktok.com",
    pathname: "/@friend",
    elementsById: {
      __UNIVERSAL_DATA_FOR_REHYDRATION__: {
        textContent: JSON.stringify({
          __DEFAULT_SCOPE__: {
            "webapp.app-context": {
              user: { uniqueId: "me", nickName: "Me", secUid: "sec_me" }
            }
          }
        })
      }
    }
  });
  h.emitPageHook({
    platform: "tiktok",
    url: "https://www.tiktok.com/api/user/list/?scene=67&secUid=sec_me&count=30",
    body: JSON.stringify({ statusCode: 0, total: 500, userList: [{ user: { uniqueId: "follower1" } }] })
  });
  h.emitPageHook({
    platform: "tiktok",
    url: "https://www.tiktok.com/api/user/list/?scene=30&secUid=sec_me&count=30",
    body: JSON.stringify({ statusCode: 0, total: 20, userList: [{ user: { uniqueId: "suggested1" } }] })
  });
  h.emitPageHook({
    platform: "tiktok",
    url: "https://www.tiktok.com/api/user/list/?scene=21&secUid=sec_friend&count=30",
    body: JSON.stringify({ statusCode: 0, total: 99, userList: [{ user: { uniqueId: "friend_follow" } }] })
  });
  const res = await h.sendMessage({ type: "DETECT_PROFILE" });
  assert.equal(res.profile.handle, "me");
  assert.equal(res.profile.following.length, 0);
  assert.equal(res.profile.following_count, 0);
}

// 9. Intercepted own /api/user/list (scene=21, matching secUid) preserves total count
{
  const h = createHarness({
    hostname: "www.tiktok.com",
    pathname: "/foryou",
    elementsById: {
      __UNIVERSAL_DATA_FOR_REHYDRATION__: {
        textContent: JSON.stringify({
          __DEFAULT_SCOPE__: {
            "webapp.app-context": {
              user: { uniqueId: "me", nickName: "Me", secUid: "sec_me" }
            }
          }
        })
      }
    }
  });
  h.emitPageHook({
    platform: "tiktok",
    url: "https://www.tiktok.com/api/user/list/?scene=21&secUid=sec_me&count=30",
    body: JSON.stringify({
      statusCode: 0,
      total: 142,
      userList: [
        { user: { uniqueId: "creator_a", nickname: "A" } },
        { user: { uniqueId: "creator_b", nickname: "B" } }
      ]
    })
  });
  const res = await h.sendMessage({ type: "DETECT_PROFILE" });
  assert.equal(res.profile.following.length, 2);
  assert.equal(res.profile.following_count, 142);
}

// 10. Broad DOM selectors are ignored and do not block API fetch
{
  let fetchCalled = false;
  const h = createHarness({
    hostname: "www.tiktok.com",
    pathname: "/foryou",
    elementsById: {
      __UNIVERSAL_DATA_FOR_REHYDRATION__: {
        textContent: JSON.stringify({
          __DEFAULT_SCOPE__: {
            "webapp.app-context": {
              user: { uniqueId: "me", nickName: "Me", secUid: "sec_me" }
            }
          }
        })
      }
    },
    selectorAll: {
      '[data-e2e="user-list-item"]': [{ tagName: "A", getAttribute: () => "/@bogus" }],
      '[class*="Following"] a[href^="/@"]': [{ tagName: "A", getAttribute: () => "/@bogus2" }]
    },
    fetchImpl: async (url) => {
      fetchCalled = true;
      assert.ok(url.includes("scene=21"));
      assert.ok(url.includes("secUid=sec_me"));
      return {
        ok: true,
        text: async () =>
          JSON.stringify({
            statusCode: 0,
            total: 12,
            userList: [{ user: { uniqueId: "real_follow", nickname: "Real" } }]
          })
      };
    }
  });
  const res = await h.sendMessage({ type: "DETECT_PROFILE" });
  assert.equal(fetchCalled, true);
  assert.equal(res.profile.following.length, 1);
  assert.equal(res.profile.following[0].handle, "real_follow");
  assert.equal(res.profile.following_count, 12);
}

// 11. Own profile stats.followingCount is used as authoritative following_count
{
  const h = createHarness({
    hostname: "www.tiktok.com",
    pathname: "/@me",
    elementsById: {
      __UNIVERSAL_DATA_FOR_REHYDRATION__: {
        textContent: JSON.stringify({
          __DEFAULT_SCOPE__: {
            "webapp.app-context": {
              user: { uniqueId: "me", nickName: "Me", secUid: "sec_me" }
            },
            "webapp.user-detail": {
              userInfo: {
                user: { uniqueId: "me", nickName: "Me", secUid: "sec_me" },
                stats: { followingCount: 87 }
              }
            }
          }
        })
      }
    },
    fetchImpl: async () => ({
      ok: true,
      text: async () =>
        JSON.stringify({
          statusCode: 0,
          total: 30,
          userList: [{ user: { uniqueId: "creator_1" } }]
        })
    })
  });
  const res = await h.sendMessage({ type: "DETECT_PROFILE" });
  assert.equal(res.profile.following.length, 1);
  assert.equal(res.profile.following_count, 87);
}

console.log("All 11 detectProfile & detectFollowing assertions passed.");

// 12. SCAN_PAGE_PROFILE clicks following-count, captures page_hook /api/user/list + recent_posts
{
  let hookEmitted = false;
  const h = createHarness({
    hostname: "www.tiktok.com",
    pathname: "/@target",
    elementsById: {
      __UNIVERSAL_DATA_FOR_REHYDRATION__: {
        textContent: JSON.stringify({
          __DEFAULT_SCOPE__: {
            "webapp.user-detail": {
              userInfo: {
                user: { uniqueId: "target", nickname: "Target", signature: "Target bio", secUid: "sec_target" },
                stats: { followingCount: 55 }
              }
            }
          }
        })
      }
    },
    selectors: {
      '[data-e2e="following-count"]': {
        innerText: "55",
        click: () => {
          if (hookEmitted) return;
          hookEmitted = true;
          h.emitPageHook({
            platform: "tiktok",
            url: "https://www.tiktok.com/api/user/list/?scene=21&secUid=sec_target&count=30",
            body: JSON.stringify({
              statusCode: 0,
              total: 55,
              userList: [
                { user: { uniqueId: "f1", nickname: "F1", signature: "Zen & mindfulness" } },
                { user: { uniqueId: "f2", nickname: "F2", signature: "Reflection daily" } }
              ]
            })
          });
        }
      }
    },
    selectorAll: {
      '[data-e2e="user-post-item"]': [
        {
          querySelector: (sel) =>
            sel === '[data-e2e="user-post-item-desc"]'
              ? { innerText: "Quán chiếu nội tâm mỗi ngày #noitam #thien" }
              : null
        }
      ]
    }
  });
  const res = await h.sendMessage({ type: "SCAN_PAGE_PROFILE" });
  assert.equal(res.ok, true);
  assert.equal(res.profile.handle, "target");
  assert.equal(res.profile.following.length, 2);
  assert.equal(res.profile.following_count, 55);
  assert.equal(res.profile.recent_posts.length, 1);
  assert.ok(res.profile.recent_posts[0].hashtags.includes("noitam"));
  const progressEvents = h.sentMessages.filter((m) => m && m.type === "PROFILE_SCAN_PROGRESS");
  assert.ok(progressEvents.length >= 4, `expected >= 4 progress events, got ${progressEvents.length}`);
  for (let i = 0; i < progressEvents.length; i++) {
    assert.ok(typeof progressEvents[i].message === "string" && progressEvents[i].message.length > 0);
    if (i > 0) assert.ok(progressEvents[i].pct >= progressEvents[i - 1].pct, "progress pct must be non-decreasing");
  }
}

// 13. SCAN_PAGE_PROFILE falls back to [role="dialog"] a[href^="/@"] when API is not intercepted
{
  let dialogOpen = false;
  const h = createHarness({
    hostname: "www.tiktok.com",
    pathname: "/@target2",
    elementsById: {
      __UNIVERSAL_DATA_FOR_REHYDRATION__: {
        textContent: JSON.stringify({
          __DEFAULT_SCOPE__: {
            "webapp.user-detail": {
              userInfo: {
                user: { uniqueId: "target2", nickname: "Target 2", signature: "Bio 2", secUid: "sec_t2" },
                stats: { followingCount: 3 }
              }
            }
          }
        })
      }
    },
    selectors: {
      '[data-e2e="following-count"]': {
        innerText: "3",
        click: () => {
          dialogOpen = true;
        }
      }
    },
    selectorAll: {}
  });
  // Inject dialog links dynamically via a separate harness with static dialog nodes
  const h2 = createHarness({
    hostname: "www.tiktok.com",
    pathname: "/@target2",
    elementsById: {
      __UNIVERSAL_DATA_FOR_REHYDRATION__: {
        textContent: JSON.stringify({
          __DEFAULT_SCOPE__: {
            "webapp.user-detail": {
              userInfo: {
                user: { uniqueId: "target2", nickname: "Target 2", signature: "Bio 2", secUid: "sec_t2" },
                stats: { followingCount: 3 }
              }
            }
          }
        })
      }
    },
    selectors: {
      '[data-e2e="following-count"]': { innerText: "3", click: () => {} },
      '[role="dialog"], [data-e2e="follow-info-popup"]': { innerText: "Following list", querySelectorAll: () => [] }
    },
    selectorAll: {
      '[role="dialog"] a[href^="/@"], [data-e2e="follow-info-popup"] a[href^="/@"], [data-e2e="user-list-item"], [data-e2e="following-item"]': [
        {
          tagName: "A",
          getAttribute: (n) => (n === "href" ? "/@dialog_creator" : ""),
          closest: () => null,
          parentElement: { querySelector: () => ({ innerText: "Dialog Creator" }) }
        }
      ]
    }
  });
  const res = await h2.sendMessage({ type: "SCAN_PAGE_PROFILE" });
  assert.equal(res.ok, true);
  assert.equal(res.profile.following.length, 1);
  assert.equal(res.profile.following[0].handle, "dialog_creator");
  assert.equal(res.profile.following_count, 3);
  void h;
  void dialogOpen;
}

console.log("All 13 detectProfile, detectFollowing & scanPageProfile assertions passed.");

// 14. START_SCROLL resolves canonical /video/<id> URL from buffered feed payload + xgwrapper id
{
  const card = {
    id: "xgwrapper-0-7725006574028098836",
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const h = createHarness({
    hostname: "www.tiktok.com",
    pathname: "/foryou",
    selectorAll: {
      video: [
        {
          getBoundingClientRect: () => ({ width: 400, height: 700, top: 100, bottom: 800 }),
          closest: () => card
        }
      ]
    }
  });
  h.emitPageHook({
    platform: "tiktok",
    url: "https://www.tiktok.com/api/recommend/item_list/?count=10",
    body: JSON.stringify({
      itemList: [
        {
          id: "7725006574028098836",
          desc: "Có trong đầu ắt sẽ có trong tay #manifest",
          author: { uniqueId: "manifestkhongkho", nickname: "ma ni fest" },
          music: { title: "original sound" }
        }
      ]
    })
  });
  await h.sendMessage({ type: "START_SCROLL", autoEngage: true });
  // Wait for 3s capture delay + assess + interaction
  await new Promise((r) => setTimeout(r, 3300));
  await h.sendMessage({ type: "STOP_SCROLL" });
  const capIdx = h.sentMessages.findIndex((m) => m && m.type === "CAPTURE_FRAME");
  const assessIdx = h.sentMessages.findIndex((m) => m && m.type === "ASSESS_CURRENT_POST");
  assert.ok(capIdx !== -1, "expected CAPTURE_FRAME message");
  assert.ok(assessIdx > capIdx, "expected CAPTURE_FRAME before ASSESS_CURRENT_POST");
  const assess = h.sentMessages[assessIdx];
  assert.equal(
    assess.post.url,
    "https://www.tiktok.com/@manifestkhongkho/video/7725006574028098836"
  );
  assert.equal(assess.post.author_handle, "manifestkhongkho");
}

console.log("All 14 detectProfile, detectFollowing, scanPageProfile & feed URL assertions passed.");
