import { library } from "./watch.js";
const saved = library();
let shelf = 0;
let currentRows = [];
const $ = (s) => document.querySelector(s);
const icon = (n) => '<img alt="" src="/icons/' + n + '.svg">';
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");
const dialog = $("dialog"),
  article = $("article"),
  hero = $("#hero"),
  grid = $("#grid"),
  search = $("#search");
let videos = [],
  category = "",
  slide = 0;
async function api(path, method = "GET", body) {
  const r = await fetch("/api/" + path, {
    method,
    headers: { "Content-Type": "application/json", "X-TeleStream": "1" },
    body: JSON.stringify(body),
  });
  if (!r.ok)
    throw Error(
      {
        401: "Vui lòng đăng nhập lại.",
        400: "Kiểm tra thông tin đã nhập hoặc liên kết MP4 HTTPS.",
        409: "Từ khóa hoặc liên kết đã tồn tại.",
        502: "Dịch vụ bên ngoài chưa phản hồi. Hãy kiểm tra cấu hình.",
        503: "Chưa cấu hình mật khẩu quản trị trên máy chủ.",
        404: "Video không tồn tại hoặc đã bị ẩn.",
      }[r.status] || "Không thể thực hiện yêu cầu.",
    );
  if (r.status === 200) return r.json();
}
function show(html) {
  article.innerHTML = html;
  $("#message").textContent = "";
  if (!dialog.open) dialog.showModal();
}
$("#close").onclick = () => dialog.close();
dialog.onclose = () => article.replaceChildren();
function copy(text) {
  return async (e) => {
    const el = e.currentTarget;
    try {
      await navigator.clipboard.writeText(text);
      el.textContent = "Đã sao chép";
    } catch {
      prompt("Sao chép nội dung:", text);
    }
  };
}
const frame = (id) =>
  '<iframe src="' +
  location.origin +
  "/embed/" +
  id +
  '" width="640" height="360" allowfullscreen></iframe>';
const player = (v) =>
  '<video controls autoplay playsinline src="' +
  "/api/videos/" +
  v.id +
  "/stream" +
  '"></video>';

function track(v, video) {
  video.addEventListener(
    "playing",
    async () => {
      try {
        await api("videos/" + v.id + "/view", "POST");
        v.views++;
      } catch {}
    },
    { once: true },
  );
}
function play(v) {
  const next = currentRows[(currentRows.indexOf(v) + 1) % currentRows.length];
  show(
    "<h2>" +
      esc(v.title) +
      "</h2>" +
      player(v) +
      '<div class="actions tools"><button id="like"></button><button id="later"></button><button id="share">' +
      icon("share-2") +
      'Chia sẻ</button><button id="copy">' +
      icon("code-xml") +
      "Mã nhúng</button></div>" +
      '<div class="actions tools"><label>Tốc độ <select id="speed">' +
      [0.5, 0.75, 1, 1.25, 1.5, 2]
        .map(
          (n) =>
            "<option " + (n === 1 ? "selected" : "") + ">" + n + "×</option>",
        )
        .join("") +
      '</select></label><button id="repeat">Lặp lại</button><button id="next">Tiếp theo ' +
      icon("skip-forward") +
      "</button></div>",
  );
  const video = $("article video");
  track(v, video);
  $("#copy").onclick = copy(frame(v.id));
  $("#share").onclick = copy(location.origin + "/?v=" + v.id);
  $("#speed").onchange = (e) =>
    (video.playbackRate = parseFloat(e.target.value));
  $("#repeat").onclick = (e) =>
    e.currentTarget.classList.toggle("on", (video.loop = !video.loop));
  $("#next").disabled = !next || next === v;
  $("#next").onclick = () => play(next);
  for (const [key, name, img] of [
    ["like", "Yêu thích", "heart"],
    ["later", "Xem sau", "bookmark"],
  ]) {
    const button = $("#" + key);
    button.innerHTML = icon(img) + name;
    button.classList.toggle("on", !!saved.get(v.id)[key]);
    button.onclick = () => {
      saved.update(v.id, { [key]: button.classList.toggle("on") });
      render();
    };
  }
  video.onloadedmetadata = () => {
    const pos = saved.get(v.id).time;
    if (pos > 1 && pos < video.duration - 1) video.currentTime = pos;
  };
  video.ontimeupdate = () => {
    if (video.currentTime > 0)
      saved.update(v.id, {
        seen: Date.now(),
        time: video.ended ? 0 : video.currentTime,
      });
  };
  video.onended = () => saved.update(v.id, { time: 0 });
  video.onerror = () =>
    ($("#message").textContent = "Không phát được video này.");
}
dialog.addEventListener("close", () => {
  if (videos.length) render();
});
document.querySelectorAll(".shelves button").forEach(
  (b, i) =>
    (b.onclick = () => {
      shelf = i;
      category = "";
      search.value = "";
      $("#sort").selectedIndex = 0;
      $(".shelves .selected").classList.remove("selected");
      b.classList.add("selected");
      render();
    }),
);
function cover(container, v, heroImage = false) {
  const media = document.createElement(v.poster ? "img" : "video");
  if (heroImage) media.className = "back";
  if (v.poster) {
    media.alt = "";
    media.onerror = () => {
      media.remove();
      cover(container, { ...v, poster: "" }, heroImage);
    };
    media.src = v.poster;
  } else {
    media.muted = true;
    media.playsInline = true;
    media.preload = "metadata";
    media.onloadedmetadata = () => {
      if (!Number.isFinite(media.duration)) return;
      const seconds = Math.floor(media.duration);
      const label = document.createElement("time");
      label.textContent = [
        ...(seconds >= 3600 ? [Math.floor(seconds / 3600)] : []),
        Math.floor(seconds / 60) % 60,
        seconds % 60,
      ]
        .map((n) => String(n).padStart(2, "0"))
        .join(":");
      if (!heroImage) container.append(label);
    };
    media.onerror = () => {
      media.remove();
      if (!heroImage) container.insertAdjacentHTML("afterbegin", icon("film"));
    };
    media.src = "/api/videos/" + v.id + "/stream#t=1";
  }
  container.prepend(media);
}
function feature() {
  const featured = videos.slice(0, 4);
  hero.hidden = !!shelf || !featured.length || !!search.value || !!category;
  if (hero.hidden) return hero.replaceChildren();
  slide = (slide + featured.length) % featured.length;
  const v = featured[slide];
  hero.innerHTML = `
<div class="feature"><strong>${icon("flame")} VIDEO NỔI BẬT</strong>
<h1>${esc(v.title)}</h1>
<div class="meta">${icon("folder")} ${esc(v.category)} <i></i> ${v.views} lượt xem</div>
<div class="actions"><button class="primary" id="watch">▶ &nbsp; Xem ngay</button><button id="embed">${icon("code-xml")} Mã nhúng</button></div></div>
<div class="dots">${featured.map((_, i) => '<button aria-label="Video ' + (i + 1) + '" class="' + (slide === i ? "active" : "") + '"></button>').join("")}</div>
<div class="arrows"><button aria-label="Trước">${icon("chevron-left")}</button><button aria-label="Tiếp">${icon("chevron-right")}</button></div>`;
  cover(hero, v, true);
  if (featured.length === 1) {
    $(".dots").hidden = true;
    $(".arrows").hidden = true;
  }
  $("#watch").onclick = () => play(v);
  $("#embed").onclick = copy(frame(v.id));
  document.querySelectorAll(".dots button").forEach(
    (b, i) =>
      (b.onclick = () => {
        slide = i;
        feature();
      }),
  );
  $(".arrows button").onclick = () => {
    slide--;
    feature();
  };
  $(".arrows button:last-child").onclick = () => {
    slide++;
    feature();
  };
}
const fold = (s) =>
  s.normalize("NFD").toLowerCase().replace(/\p{M}/gu, "").replaceAll("đ", "d");
function render() {
  feature();
  const categories = ["", ...new Set(videos.map((v) => v.category))];
  $("#filters").replaceChildren(
    ...categories.map((c) => {
      const b = document.createElement("button");
      b.innerHTML = c ? esc(c) : icon("layout-grid") + "Tất cả";
      b.classList.toggle("active", c === category);
      b.onclick = () => {
        category = c;
        render();
      };
      return b;
    }),
  );
  let rows = videos.filter(
    (v) =>
      (!shelf || saved.get(v.id)[["", "like", "later", "seen"][shelf]]) &&
      (!category || v.category === category) &&
      fold(v.title).includes(fold(search.value.trim())),
  );
  if (shelf === 3)
    rows.sort((a, b) => saved.get(b.id).seen - saved.get(a.id).seen);
  if ($("#sort").selectedIndex === 3) rows.sort((a, b) => b.views - a.views);
  if ($("#sort").selectedIndex === 1) rows.reverse();
  if ($("#sort").selectedIndex === 2)
    rows.sort((a, b) => a.title.localeCompare(b.title, "vi"));
  currentRows = rows;
  $(".line h2").textContent = [
    "Thư viện video",
    "Yêu thích",
    "Xem sau",
    "Lịch sử",
  ][shelf];
  $("footer").innerHTML =
    shelf === 3
      ? '<button id="clear">Xóa lịch sử</button>'
      : videos.length +
        " video · " +
        (categories.length - 1) +
        " danh mục · " +
        videos.reduce((n, v) => n + v.views, 0) +
        " lượt xem";
  if ($("#clear"))
    $("#clear").onclick = () => {
      saved.clear();
      render();
    };
  $("#count").textContent = rows.length;
  grid.replaceChildren(
    ...rows.map((v) => {
      const b = document.createElement("button");
      b.className = "card";
      b.innerHTML = `<div class="thumb"><span>▶</span></div><b>${esc(v.title)}</b><small>${esc(v.category)} · ${v.views} lượt xem${saved.get(v.id).like ? " ♥" : ""}</small>`;
      cover(b.querySelector(".thumb"), v);
      b.onclick = () => play(v);
      return b;
    }),
  );
  if (!videos.length && !shelf) {
    grid.innerHTML =
      '<div class="empty">' +
      icon("video") +
      '<h2>Thư viện chưa có video</h2><p>Tải tệp MP4 lên hoặc kết nối liên kết video HTTPS trong Quản trị.</p><button class="primary">Thêm video đầu tiên</button></div>';
    $(".empty button").onclick = () => $("#admin").click();
    return;
  }
  if (!rows.length)
    grid.textContent =
      shelf && !search.value && !category
        ? [
            "",
            "Nhấn Yêu thích trong trình phát để lưu video.",
            "Nhấn Xem sau trong trình phát để lưu video.",
            "Bạn chưa xem video nào.",
          ][shelf]
        : videos.length
          ? "Không tìm thấy video phù hợp."
          : "Chưa có video.";
}
async function load() {
  try {
    videos = await api("videos");
    category = "";
    render();
  } catch {
    grid.innerHTML = "<button>Không tải được video. Thử lại</button>";
    $("#grid button").onclick = load;
  }
}
search.oninput = render;
$("#sort").onchange = render;
document.onkeydown = (e) => {
  if (e.key === "/" && !dialog.open && e.target !== search) {
    e.preventDefault();
    search.focus();
  }
};
$("#docs").onclick = () => {
  const paths = [
    "/api/videos",
    "/api/stats",
    "/api/videos/" + (videos[0]?.id ?? "ID") + "/stream",
    "/api/videos/" + (videos[0]?.id ?? "ID"),
    "/embed/" + (videos[0]?.id ?? "ID"),
  ];
  show(
    "<h2>Tài liệu API</h2><p>Danh sách, chi tiết và trình phát nhúng của video công khai.</p>" +
      paths
        .map(
          (p) => '<button class="path">GET ' + p + icon("copy") + "</button>",
        )
        .join(""),
  );
  document
    .querySelectorAll(".path")
    .forEach((b, i) => (b.onclick = copy(location.origin + paths[i])));
};
if (location.pathname.startsWith("/embed/")) {
  document.body.className = "embedded";
  document.body.textContent = "Đang tải…";
  try {
    const v = await api("videos/" + location.pathname.split("/").pop());
    document.body.innerHTML = player(v);
    track(v, $("video"));
    $("video").onerror = () =>
      (document.body.textContent = "Không phát được video.");
  } catch (e) {
    document.body.textContent = e.message;
  }
} else
  load().then(() => {
    const id = new URLSearchParams(location.search).get("v");
    if (id) {
      const v = videos.find((v) => String(v.id) === id);
      if (v) play(v);
      else show("<h2>Video không khả dụng</h2>");
    }
  });
async function manage() {
  const [rows, session] = await Promise.all([
    api("admin/videos"),
    api("session"),
  ]);
  const published = rows.filter((v) => v.published).length;
  show(
    "<h2>Quản trị video</h2>" +
      (session.demo
        ? "<p>Bản dùng thử · Dữ liệu đặt lại khi máy chủ khởi động lại.</p>"
        : "") +
      "<p>" +
      published +
      " công khai · " +
      (rows.length - published) +
      " bản nháp · " +
      rows.reduce((sum, v) => sum + v.views, 0) +
      ' lượt xem</p><div class="actions tools"><button class="primary" id="new">Thêm link</button><button id="upload">Tải MP4</button><button id="rules">Quy tắc</button><button id="ai">AI</button><button id="bot">Telegram</button><button id="logout">Đăng xuất</button></div><input type="search" id="filterAdmin" placeholder="Tìm trong kho video">' +
      rows
        .map(
          (v) =>
            '<button class="row">' +
            esc(v.title) +
            (v.published ? "" : " (Ẩn)") +
            icon("pencil") +
            "</button>",
        )
        .join(""),
  );
  $("#rules").onclick = guard(rules);
  $("#bot").onclick = guard(bot);
  $("#ai").onclick = guard(ai);
  $("#upload").onclick = guard(upload);
  $("#filterAdmin").oninput = (e) =>
    document
      .querySelectorAll(".row")
      .forEach(
        (b) => (b.hidden = !fold(b.textContent).includes(fold(e.target.value))),
      );
  $("#new").onclick = () => edit({ published: true });
  $("#logout").onclick = guard(async () => {
    await api("admin/logout", "POST");
    dialog.close();
  });
  document
    .querySelectorAll(".row")
    .forEach((b, i) => (b.onclick = () => edit(rows[i])));
}
function guard(action) {
  return async (e) => {
    e.preventDefault();
    try {
      await action();
    } catch (err) {
      if (err.message.includes("đăng nhập")) return login();
      if (!dialog.open) show("<h2>Quản trị</h2>");
      $("#message").textContent = err.message;
    }
  };
}
function edit(v) {
  show(`<h2>${v.id ? "Sửa" : "Thêm"} video</h2><form>
<label>Tiêu đề<input id="title" required maxlength="120" value="${esc(v.title || "")}"></label>
<label>Danh mục<input id="category" required maxlength="40" value="${esc(v.category || "")}"></label>
<label>Nguồn video (liên kết MP4 HTTPS hoặc tệp nội bộ)<input id="src" required value="${esc(v.src || "")}" ${v.src?.startsWith("/") ? "readonly" : ""}></label>${!v.src?.startsWith("/") ? '<button id="suggest" type="button">Gợi ý tiêu đề và danh mục</button>' : ""}
<label>Ảnh bìa HTTPS (tùy chọn)<input type="url" id="poster" placeholder="Để trống để lấy khung hình từ video" value="${esc(v.poster || "")}"></label>
<label><input type="checkbox" id="published" ${v.published ? "checked" : ""}> Công khai</label>
<div class="actions"><button class="primary">Lưu</button><button type="button" id="cancel">Quay lại</button>${v.id ? '<button type="button" id="delete">Xóa</button>' : ""}</div></form>`);
  if ($("#suggest"))
    $("#suggest").onclick = guard(async () => {
      $("#message").textContent = "Đang tạo gợi ý…";
      const form = $("form");
      const preview = await api("admin/preview", "POST", {
        src: $("#src").value,
      });
      if (!form.isConnected) return;
      $("#title").value = preview.title;
      $("#category").value = preview.category;
      $("#message").textContent =
        "Đã điền gợi ý, bạn có thể chỉnh sửa trước khi lưu.";
    });
  $("#cancel").onclick = guard(manage);
  $("form").onsubmit = guard(async () => {
    await api(
      "admin/videos" + (v.id ? "/" + v.id : ""),
      v.id ? "PUT" : "POST",
      {
        title: $("#title").value,
        category: $("#category").value,
        src: $("#src").value,
        poster: $("#poster").value.trim(),
        published: $("#published").checked,
      },
    );
    await load();
    await manage();
  });
  if (v.id)
    $("#delete").onclick = guard(async () => {
      if (!confirm("Xóa video này?")) return;
      await api("admin/videos/" + v.id, "DELETE");
      await load();
      await manage();
    });
}
function login() {
  show(
    '<h2>Đăng nhập quản trị</h2><form><label>Mật khẩu<input required type="password" autocomplete="current-password"></label><button class="primary">Đăng nhập</button></form>',
  );
  $("form").onsubmit = guard(async () => {
    try {
      await api("login", "POST", { password: $("form input").value });
    } catch (e) {
      if (e.message.includes("đăng nhập")) throw Error("Mật khẩu không đúng.");
      throw e;
    }
    await manage();
  });
}
if ($("#admin"))
  $("#admin").onclick = guard(async () => {
    const state = await api("session");
    if (state.admin) return manage();
    if (!state.demo) return login();
    show(
      '<h2>Quản trị dùng thử</h2><p>Thư viện tạm dùng chung trong Preview. Chỉ thêm nội dung công khai. Dữ liệu sẽ mất khi khởi động lại máy chủ.</p><button id="try" class="primary">Vào quản trị</button>',
    );
    $("#try").onclick = guard(async () => {
      await api("login", "POST", { demo: true });
      await manage();
    });
  });
function panel(title, html) {
  show(
    "<h2>" +
      title +
      "</h2>" +
      html +
      '<button class="backAdmin">Quay lại quản trị</button>',
  );
  $(".backAdmin").onclick = guard(manage);
}
async function rules() {
  const list = await api("admin/rules");
  panel(
    "Quy tắc phân loại",
    '<p>Khớp tiêu đề không dấu, ưu tiên từ khóa dài nhất.</p><form><label>Từ khóa<input required maxlength="40" id="keyword"></label><label>Danh mục<input required maxlength="40" id="target"></label><button class="primary">Thêm quy tắc</button></form>' +
      list
        .map(
          (r) =>
            '<div class="rule"><button class="row">' +
            esc(r.keyword) +
            " → " +
            esc(r.category) +
            icon("pencil") +
            '</button><button aria-label="Xóa quy tắc" class="remove">' +
            icon("trash-2") +
            "</button></div>",
        )
        .join(""),
  );
  let id;
  document.querySelectorAll(".rule").forEach((el, i) => {
    const rule = list[i];
    el.querySelector(".row").onclick = () => {
      id = rule.id;
      $("#keyword").value = rule.keyword;
      $("#target").value = rule.category;
      $("form button").textContent = "Lưu thay đổi";
      $("#keyword").focus();
    };
    el.querySelector(".remove").onclick = guard(async () => {
      if (!confirm("Xóa quy tắc này?")) return;
      await api("admin/rules/" + rule.id, "DELETE");
      await rules();
    });
  });
  $("form").onsubmit = guard(async () => {
    await api("admin/rules" + (id ? "/" + id : ""), id ? "PUT" : "POST", {
      keyword: $("#keyword").value,
      category: $("#target").value,
    });
    await rules();
  });
}
async function ai() {
  const { provider, providers } = await api("admin/ai");
  const names = {
    local: "Từ tên tệp · ngoại tuyến",
    openai: "OpenAI",
    gemini: "Gemini",
  };
  panel(
    "Gợi ý tiêu đề",
    "<p>Khi bật AI, tên tệp hoặc chú thích Telegram sẽ được gửi đến nhà cung cấp đã chọn.</p><form>" +
      Object.keys(names)
        .map(
          (k) =>
            '<label><input type="radio" name="provider" value="' +
            k +
            '" ' +
            (provider === k ? "checked" : "") +
            (providers[k] ? "" : " disabled") +
            "> " +
            names[k] +
            (providers[k] ? "" : " · Chưa cấu hình") +
            "</label>",
        )
        .join("") +
      '<button class="primary">Lưu lựa chọn</button></form>',
  );
  $("form").onsubmit = guard(async () => {
    await api("admin/ai", "PUT", { provider: $("form input:checked").value });
    $("#message").textContent = "Đã lưu lựa chọn.";
  });
}
async function bot() {
  const state = await api("admin/bot");
  panel(
    "Telegram Bot",
    (state.configured
      ? "<p>" +
        (state.connected ? "Đã kết nối" : "Chưa kết nối") +
        " · " +
        state.pending +
        " cập nhật đang chờ · " +
        state.allowedChats +
        ' nhóm/kênh được phép</p><button id="toggle">' +
        (state.connected ? "Ngắt kết nối" : "Kết nối webhook") +
        "</button>"
      : "<p>Chưa cấu hình bot, kênh nhận tin hoặc địa chỉ webhook công khai.</p>") +
      "<p>Bot nhận bài mới từ các nhóm/kênh được phép: một liên kết MP4 HTTPS hoặc một tệp MP4 tối đa 20 MB. Video được lưu dưới dạng bản nháp để duyệt.</p>",
  );
  if ($("#toggle"))
    $("#toggle").onclick = guard(async () => {
      if (!confirm("Thay đổi kết nối webhook của bot?")) return;
      await api("admin/bot", "PUT", { connected: !state.connected });
      await bot();
    });
}
function upload() {
  panel(
    "Tải video lên",
    '<form><label>MP4 tối đa 20 MB<input required type="file" accept="video/mp4"></label><label>Tiêu đề<input required id="name" maxlength="120"></label><button class="primary">Tạo bản nháp</button></form>',
  );
  const input = $("form input");
  input.onchange = () =>
    ($("#name").value = (input.files[0]?.name || "")
      .replace(/\.mp4$/i, "")
      .slice(0, 120));
  $("form").onsubmit = guard(async () => {
    const file = input.files[0];
    if (file.size > 20971520) throw Error("Tệp lớn hơn 20 MB.");
    const b = $("form button");
    b.disabled = true;
    try {
      $("#message").textContent = "Đang tải lên…";
      const r = await fetch(
        "/api/admin/upload?title=" + encodeURIComponent($("#name").value),
        {
          method: "POST",
          headers: { "Content-Type": "video/mp4", "X-TeleStream": "1" },
          body: file,
        },
      );
      if (r.status === 401) return login();
      if (!r.ok) throw Error("Không thể lưu tệp. Vui lòng chọn MP4 hợp lệ.");
      const { id } = await r.json();
      edit((await api("admin/videos")).find((v) => v.id === id));
    } finally {
      b.disabled = false;
    }
  });
}
