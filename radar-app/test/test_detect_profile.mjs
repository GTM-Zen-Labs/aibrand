import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentJs = fs.readFileSync(path.join(__dirname, "../extension/content.js"), "utf8");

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
    body: { innerText: "" },
    getElementById: (id) => elementsById[id] || null,
    querySelector: (sel) => selectors[sel] || null,
    querySelectorAll: (sel) => selectorAll[sel] || []
  };
  const window = {
    innerHeight: 900,
    innerWidth: 1440,
    addEventListener: (type, fn) => {
      winListeners[type] = winListeners[type] || [];
      winListeners[type].push(fn);
    }
  };
  const chrome = {
    runtime: {
      onMessage: { addListener: (fn) => { msgListener = fn; } },
      sendMessage: async () => ({})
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
