# ♟️ Grandmaster AI — Chess Solver Extension

Extension Chrome/Edge (Manifest V3) tích hợp engine **Stockfish WASM** chạy hoàn toàn cục bộ trên trình duyệt để phân tích thế cờ và gợi ý nước đi thời gian thực trên **Chess.com** — không cần API bên ngoài.

![Extension Preview](src/assets/icon-128.png)

---

## ✨ Tính năng chính

### 🧠 Engine Stockfish WASM cục bộ
- **Chạy hoàn toàn trên máy (Local)**: Đóng gói sẵn `stockfish.js` và `stockfish.wasm`, chạy trong Web Worker tách biệt qua Offscreen Document nên không làm đơ trang Chess.com.
- **Phân tích đa nhánh (`MultiPV = 3`)**: Tính toán đồng thời nước đi tối ưu nhất và các nước thay thế.
- **Tự nhận diện thông minh**: Tự động xác định phe Trắng/Đen, phát hiện lượt đi (ưu tiên theo đồng hồ đang chạy, dự phòng qua danh sách nước đi) và tự đồng bộ lại khi bắt đầu ván mới mà không cần tải lại trang.

### 🟢 Hiển thị chấm gợi ý tối giản & Tùy chỉnh độ mờ
- Thay vì mũi tên che bàn cờ, extension hiển thị các **chấm tròn mờ nhẹ** (SVG overlay):
  - **Chấm xanh lá**: Nước đi tốt nhất (`from` chấm nhỏ mờ, `to` chấm lớn hơn).
  - **Chấm vàng**: Nước đi thay thế.
- **Thanh trượt chỉnh độ mờ trực tiếp (`0% – 100%`)** ngay trong Popup cho riêng **Green Dot** (mặc định `40%`) và **Yellow Dot** (mặc định `35%`). Thay đổi áp dụng ngay lập tức lên bàn cờ; kéo về `0%` để ẩn từng màu.
- **Giao diện sạch trên Chess.com**: Đã ẩn các nút nổi che màn hình (phù hợp cả trên màn hình điện thoại) và gom toàn bộ điều khiển vào Popup.

### ⚡ 3 chế độ tốc độ (Speed Mode) & C-Mode
| Chế độ | Stockfish Skill | Thời gian tính (`movetime`) | Tốc độ Auto Move |
| :--- | :---: | :---: | :--- |
| **⚡ GM (Bullet 1 phút)** | 20 (Max) | `500ms` | Delay `50–200ms`, kéo nhanh (`Fast Drag`) |
| **🎯 Master (Rapid 3–5 phút)** | 15 (~2000 ELO) | `1000ms` | Kéo tự nhiên theo `Min/Max Delay` (mặc định `1000–2500ms`) |
| **🔍 Analysis** | 20 (Max) | `2000ms` | Kéo tự nhiên theo `Min/Max Delay` (mặc định `3500–5000ms`) |

- **C-Mode (Auto 3 Modes)**: Bật/tắt ngay trong Popup. Khi bật cùng **Auto Move**, extension sẽ tự động luân phiên ngẫu nhiên giữa 3 chế độ `GM`, `Master`, `Analysis` sau mỗi 1–2 nước.
- **Tùy chỉnh Delay**: Cho phép nhập thủ công `Min Delay (ms)` và `Max Delay (ms)` ngay trong Popup.

### 🤖 Tự động đi quân & Phục hồi nhanh
- **Auto Move**: Mô phỏng thao tác kéo-thả chuột/pointer trên bàn cờ, tự tính lại tọa độ theo khung hình (không lệch khi resize hoặc mở DevTools) và tự chọn quân phong cấp.
- **↺ Reset Solver**: Nút khởi động lại observer và đồng bộ lại bàn cờ ngay trong Popup khi cần.

---

## ⚙️ Cách hoạt động

Extension gồm 4 thành phần giao tiếp qua Chrome Messaging API và `chrome.storage.local`:

```text
[Popup UI] ──(bật/tắt, cấu hình, độ mờ, reset)──► chrome.storage.local & Content Script
                                                                │
   (1) Theo dõi DOM bàn cờ & trích xuất chuỗi FEN               ▼
[Content Script (Chess.com)] ── ANALYZE_BOARD (FEN) ──► [Background Service Worker]
       ▲                                                        │
       │                                      (2) Quản lý Offscreen Document
       │                                                        ▼
       └── ENGINE_RESPONSE (bestMove, topMoves) ◄── [Offscreen + Stockfish WASM Worker]
       │
   (3) Vẽ chấm gợi ý mờ & (nếu bật) mô phỏng Auto Move
```

1. **Content Script (`src/content/content.js`)**: Gắn `MutationObserver` lên bàn cờ và danh sách nước đi, đọc các phần tử quân cờ trên DOM để dựng chuỗi **FEN**, sau đó gửi yêu cầu phân tích.
2. **Service Worker (`src/background/service-worker.js`)**: Điều phối yêu cầu, đảm bảo Offscreen Document đang chạy và chuyển tiếp kèm cấu hình `speedMode`.
3. **Offscreen Document (`src/offscreen/offscreen.js`)**: Chạy Stockfish WASM trong Web Worker, gửi lệnh giao thức **UCI** (`position fen ...`, `go movetime ...`) và trả về `bestMove` cùng danh sách `topMoves`.
4. **Hiển thị & Thực thi**: Content Script vẽ các chấm gợi ý theo độ mờ đã thiết lập trong Popup, và nếu bật **Auto Move** sẽ thực hiện nước đi sau khoảng trễ cấu hình.

---

## 🛠️ Cài đặt

1. **Clone repository**:
   ```bash
   git clone https://github.com/kyvu09/chess-grandmaster.git
   ```
2. **Mở trang quản lý Extension**:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - *(Hỗ trợ cả trình duyệt Chromium di động có tính năng cài Extension)*
3. Bật **Developer mode** (Chế độ dành cho nhà phát triển).
4. Chọn **Load unpacked** (Tải tiện ích đã giải nén) và trỏ đến thư mục chứa repo.

---

## 🎮 Hướng dẫn sử dụng

1. Mở một ván cờ hoặc bàn phân tích trên [Chess.com](https://www.chess.com/play/computer).
2. Nhấn vào biểu tượng **Grandmaster AI** trên thanh extension để mở Popup.
3. Bấm **Activate Solver** để bắt đầu phân tích.
4. Tùy chỉnh trong Popup:
   - **↺ Reset Solver**: Khởi động lại đồng bộ bàn cờ nếu bàn cờ không phản hồi.
   - **Auto Move**: Bật/tắt chế độ tự đi quân.
   - **Speed Mode & Min/Max Delay**: Chọn mức tốc độ và thời gian trễ mong muốn.
   - **C-Mode (Auto 3 Modes)**: Bật/tắt tự động đổi ngẫu nhiên 3 chế độ khi Auto Move chạy.
   - **Green Dot / Yellow Dot**: Kéo thanh trượt `0% – 100%` để chỉnh độ mờ từng chấm gợi ý theo ý thích.

---

## 📂 Cấu trúc thư mục

```text
Chess-solver-ext/
├── manifest.json                    # Cấu hình Extension (Manifest V3)
├── readme.md                        # Tài liệu dự án
├── resize_icons.py                  # Script tạo kích thước icon
└── src/
    ├── assets/                      # Biểu tượng extension (16, 48, 128px)
    ├── background/
    │   └── service-worker.js        # Điều phối message & Offscreen Document
    ├── content/
    │   └── content.js               # Đọc DOM/FEN, vẽ chấm gợi ý, Auto Move, C-Mode
    ├── lib/
    │   └── stockfish/               # Engine Stockfish (stockfish.js & stockfish.wasm)
    ├── offscreen/
    │   ├── offscreen.html           # Tài liệu ẩn chứa Web Worker
    │   └── offscreen.js             # Giao tiếp UCI với Stockfish Worker
    └── popup/
        ├── popup.html               # Giao diện Popup điều khiển
        ├── popup.css                # Giao diện dark glassmorphism & sliders
        └── popup.js                 # Xử lý cài đặt, lưu storage & gửi lệnh
```

---

## ⚠️ Miễn trừ trách nhiệm (Disclaimer)

Dự án này chỉ dành cho **mục đích học tập, nghiên cứu kỹ thuật Extension/WASM và phân tích thế cờ**. Việc sử dụng công cụ hỗ trợ trong các ván đấu tính điểm với người chơi khác vi phạm quy định công bằng (Fair Play) của các nền tảng cờ vua và có thể dẫn đến khóa tài khoản. Vui lòng sử dụng có trách nhiệm.
