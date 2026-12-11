# Rà soát mã nguồn trước triển khai — 19/09/2026

Đã sửa trực tiếp mã nguồn; chưa triển khai Internet hoặc khởi động lại máy chủ đang phục vụ. Các bài kiểm thử chạy trên SQLite trong bộ nhớ, không mở database vận hành.

## Những lỗi đã xử lý

- Tạo nhân viên: sửa câu SELECT thiếu từ khóa khiến tài khoản đã tạo nhưng API báo lỗi.
- Thao tác ghi và lịch sử thay đổi nằm trong cùng giao dịch; thất bại thì hoàn tác.
- Không ghi mật khẩu/mã băm/token vào audit mới; lọc trường nhạy cảm khi trả audit cũ. Những bản ghi audit cũ trên ổ đĩa chưa bị chỉnh sửa.
- Đổi mật khẩu hoặc thay đổi quyền, trạng thái, trại phụ trách sẽ thu hồi phiên cũ. Bảo vệ quản trị viên hoạt động cuối cùng.
- Tài khoản đăng ký mới mặc định chờ duyệt; thêm nút duyệt/khóa người xem. Tài khoản hiện có giữ nguyên trạng thái.
- Bổ sung giới hạn đăng ký, đăng nhập và đổi mật khẩu. Bộ đếm nằm trong bộ nhớ của một tiến trình, được đặt lại khi khởi động lại.
- Đồng bộ độ dài mật khẩu tối thiểu 8 ký tự; giới hạn 72 byte UTF-8 để tránh bcrypt âm thầm cắt mật khẩu dài. Tạo quản trị viên lần đầu yêu cầu ít nhất 12 ký tự.
- Cho phép để trống số điện thoại tùy chọn khi đăng ký.
- Bịt đường truy cập trại lưu trữ trong danh sách tổng và xuất Excel; cấm thêm/sửa/xóa heo, ghi chăm sóc trong trại lưu trữ.
- Khi xóa heo, snapshot giữ cả nhật ký chăm sóc; giao dịch bảo đảm lịch sử và thao tác xóa nhất quán.
- Kiểm tra ngày thực tế, số nguyên không âm và kiểu dữ liệu cho cả thêm/sửa heo.
- Mã hóa tên trại còn sót khi dựng HTML; xử lý dữ liệu phiên bị hỏng và phiên hết hạn.
- Dừng bộ cập nhật nền khi đổi tab/đăng xuất; hiển thị lỗi thao tác bất đồng bộ.
- Đọc thời gian SQLite theo UTC và hiển thị/xuất giờ Việt Nam; không cảnh báo quá hạn ngay trong ngày dự kiến đẻ.
- Đổi nhãn chỉ số tính từ số nái đã đẻ/đã phối để không gọi nhầm là tỷ lệ thụ thai; biểu đồ quý chỉ lấy năm hiện tại.
- Trả lỗi JSON thống nhất, không trả stack trace cho client; bỏ CORS mở toàn bộ vì giao diện/API cùng nguồn.
- Cho phép DATABASE_PATH riêng, thêm thời gian chờ SQLite và đóng kết nối khi tắt máy chủ.
- Cập nhật uuid phụ thuộc của ExcelJS lên bản vá 11.1.1 bằng override; đã kiểm tra xuất/đọc Excel và conditional formatting.
- Thêm .gitignore để tránh đưa cấu hình bí mật, database, node_modules và tệp mật khẩu quản trị lên kho mã.

## Kết quả xác minh

- `npm test`: 16/16 kiểm tra đạt; bao gồm API thực qua HTTP nội bộ, phân quyền, thu hồi phiên, hoàn tác khi audit lỗi, dữ liệu đầu vào, Excel và hàm giao diện.
- `node --check`: mã JavaScript không có lỗi cú pháp.
- `npm audit --omit=dev`: không còn cảnh báo tại thời điểm kiểm tra.
- Kiểm thử giao diện hiện ở mức hàm; chưa kiểm tra thao tác trực quan trên điện thoại và trình duyệt thật.

## Trước khi chạy thật

1. Sao lưu database nhất quán, gồm dữ liệu còn trong WAL, trước khi khởi động bản mới. Không chép riêng file SQLite đang được ghi.
2. Dùng Node.js 24 trở lên; cấu hình JWT_SECRET ngẫu nhiên mạnh, NODE_ENV=production, DATABASE_PATH trên ổ lưu trữ bền vững có thư mục cha tồn tại.
3. TRUST_PROXY_HOPS chỉ đặt đúng số lớp proxy tin cậy; không cho truy cập thẳng máy chủ ứng dụng khi dựa vào cấu hình này để xác định IP.
4. Khởi động lại ứng dụng để nạp mã mới. Khi khởi động, migration bổ sung token_version cho tài khoản hiện có; không thay mật khẩu hoặc trạng thái của họ.
5. Kiểm thử thực tế đăng nhập, tạo nhân viên, duyệt người xem, ghi chăm sóc và xuất Excel trên thiết bị sử dụng tại trại.
6. Cấu hình HTTPS, tự khởi động, sao lưu định kỳ/khôi phục thử và theo dõi lỗi. Chưa thiết lập những phần hạ tầng này trong lượt rà soát mã nguồn.

## Giới hạn cần biết

- Cơ chế giới hạn yêu cầu hiện phục vụ một tiến trình. Nếu chạy nhiều bản ứng dụng, cần bộ đếm dùng chung.
- Phiên vẫn lưu trong localStorage; đã bổ sung escape và CSP nhưng cần tiếp tục giữ kỷ luật xử lý dữ liệu khi thêm giao diện mới.
- Chưa kiểm thử tải hoặc xử lý xung đột khi hai người cùng sửa một bản ghi. Hiện lần lưu sau ghi đè giá trị trường được gửi.
- Chưa có mô hình lịch sử riêng cho từng chu kỳ sinh sản. Cần thống nhất nghiệp vụ trước khi tính các chỉ số thụ thai và phối lại chuyên sâu.

## Cập nhật phân hệ Heo gột — 13/11/2026

Đã bổ sung trong mã nguồn, chưa chạy migration trên PostgreSQL production và chưa triển khai lại Render.

- Bổ sung hồ sơ chủ trại, gán nhân viên thị trường cho trại, quản lý chuồng và cấp quyền xem Heo gột theo từng trại.
- Bổ sung lứa nháp/đang nuôi/đã đóng, nhiều đợt bán, ghi cám, ghi chết, hủy có lý do, xác nhận đóng và admin mở lại.
- Báo cáo dùng chung phép tính cho API và Excel; chi tiết Excel có các sheet tổng hợp, bán, cám và chết.
- Các thay đổi lược đồ idempotent nằm trong `db-postgres/schema.sql` và được chạy khi ứng dụng khởi động. Sao lưu JSON dự phòng gồm các bảng đã có và ghi rõ các bảng mới chưa được tạo.
- `market_staff` không được dùng API heo nái, chăm sóc, vaccine hoặc danh sách trại cũ. Quyền của viewer trong phân hệ mới mặc định chưa cấp.
- Kiểm tra gần nhất: `node --check` trên 12 tệp JavaScript đã sửa, `node --test tests/fattening.test.js` (6/6 test đạt), và xác nhận `package.json` parse hợp lệ. Có test xác nhận tồn đàn theo thứ tự ngày; báo cáo lấy dữ liệu theo lô thay vì truy vấn riêng từng lứa.
- Chưa chạy kiểm thử API với PostgreSQL, chưa kiểm tra giao diện trên trình duyệt/điện thoại và chưa thử Excel endpoint thực tế. Không chạy bộ test tích hợp cũ vì test đó có thể `TRUNCATE` toàn bộ database đặt trong `DATABASE_URL`.

Trước khi cập nhật Render: sao lưu và kiểm tra khả năng khôi phục Neon; kiểm thử schema trên database staging; tạo tài khoản `market_staff` qua trang quản trị; gán người phụ trách cho các trại; cấp quyền Heo gột cho viewer theo từng trại nếu cần. Migration sẽ chạy khi phiên bản ứng dụng mới khởi động, vì vậy chỉ triển khai sau khi đã xác nhận sao lưu và lịch bảo trì.

## Cập nhật quyền tài khoản nhân viên — 14/11/2026

Đã bổ sung trong mã nguồn, chưa triển khai Render:

- Admin có thể gán/chuyển nhân viên chăm sóc sang trại đang hoạt động, bật/tắt riêng quyền chăm sóc và quyền quản lý trại/heo nái.
- Quyền chăm sóc kiểm soát xem, ghi và xuất nhật ký chăm sóc. Quyền quản lý giới hạn việc sửa heo nái, lịch tiêm và thông tin của trại được gán; không cấp quyền tạo/lưu trữ trại.
- API kiểm tra quyền ở máy chủ; thay trại hoặc quyền thu hồi phiên đăng nhập. Dữ liệu và nhật ký cũ được giữ nguyên.
- Tài khoản nhân viên hiện hữu giữ nguyên hành vi qua mặc định quyền bật khi migration thêm cột; tài khoản mới có thể cấu hình ngay lúc tạo.
- Đã kiểm thử migration từ schema cũ và API cấp quyền/chuyển trại/thu hồi phiên trên PostgreSQL cục bộ riêng; đã thử giao diện quản trị bằng trình duyệt với dữ liệu thử. Không chạy bộ test tích hợp cũ có thể xoá dữ liệu database vận hành.
- Kiểm thử phân quyền dùng `tests/staff-permissions.test.js` và yêu cầu database PostgreSQL cục bộ riêng đã nạp schema cũ cùng tài khoản `legacy_staff`; test từ chối các địa chỉ database khác.

## Cập nhật lưu trữ hồ sơ Heo gột

Đã bổ sung trong mã nguồn:

- Admin có thể lưu trữ/khôi phục hồ sơ chủ trại, chuồng, trại và lứa; các thao tác lưu trữ không xóa dữ liệu hoặc lịch sử.
- Hồ sơ chủ trại và lứa có trạng thái lưu trữ riêng; trạng thái nghiệp vụ nháp/đang nuôi/đã đóng của lứa không bị thay đổi. Lưu trữ chuồng dùng trạng thái sẵn có.
- Lứa đã lưu trữ bị ẩn khỏi danh sách mặc định và không cho ghi nghiệp vụ mới; admin có thể bật hiển thị và khôi phục. Báo cáo và Excel không bao gồm lứa đã lưu trữ hoặc thuộc trại, chuồng đã lưu trữ; dữ liệu xuất hiện lại khi được khôi phục.
- API giới hạn lưu trữ/khôi phục cho admin, ghi audit và giữ nguyên khóa liên kết. Chủ trại đã lưu trữ không thể được gán cho trại mới.
- Đổi nhãn giao diện phần ghi nhận thành “Ghi nhận heo bệnh, chết”. Nghiệp vụ hiện tại vẫn chỉ đếm heo chết và trừ vào số tồn; giao diện đã nêu rõ để không hiểu nhầm là ghi nhận bệnh không chết.
- Đã kiểm thử API lưu trữ/khôi phục, quyền admin và bảo toàn lịch sử trong `tests/fattening-archive.test.js` với PostgreSQL cục bộ biệt lập; migration từ schema cũ cũng được chạy hai lần để kiểm tra tính idempotent.
- Đã kiểm thử bộ lọc báo cáo và tất cả sheet Excel khi lưu trữ/khôi phục từng lứa, trại, chuồng; lứa không gán chuồng vẫn được đưa vào báo cáo khi đang hoạt động.

## Thay đổi ghi bán và xóa lứa

- Không còn biểu mẫu ghi heo bệnh/chết mới trong giao diện; ghi các trường hợp bán này trong ghi chú của đợt bán. Bản ghi chết trước đây vẫn được giữ và tính vào tồn đàn, hiển thị trong lịch sử riêng.
- Đợt bán đã hủy không hiển thị trong bảng bán thông thường và không được cộng vào tóm tắt; lịch sử hủy vẫn có thể mở để kiểm tra.
- Nhân viên thị trường có thể xóa vĩnh viễn lứa chưa lưu trữ thuộc trại được giao ở mọi trạng thái. Xóa luôn các đợt bán, cám, ghi chết và lịch sử đóng/mở của lứa; cần xác nhận và nhập mã lứa. Không thể khôi phục từ ứng dụng. Nhật ký audit và các bản sao lưu hiện có không bị xóa.

## Sửa thêm chuồng

- Giữ tham chiếu biểu mẫu qua thao tác bất đồng bộ, tránh báo lỗi sau khi chuồng đã được lưu; tạm khóa nút khi đang gửi.
- Nếu đã lưu nhưng không tải lại được danh sách, giao diện thông báo rõ để tránh thêm trùng. Kiểm thử giao diện bằng `tests/fattening-barn-ui.test.js`.

## Bảng kê thu chi Heo gột

- Bảng kê gắn trực tiếp với trại, không phụ thuộc lứa hoặc chuồng. Các khoản mới không lưu `batch_id`; dữ liệu cũ được gắn thêm `farm_id` và giữ `batch_id` tùy chọn để phục vụ lịch sử.
- Nhân viên thị trường phụ trách được thêm, sửa và hủy kèm lý do; admin và chủ trại chỉ được xem. Người xem không được truy cập bảng kê.
- Chỉ trại đang hoạt động cho phép ghi, sửa và hủy. Trạng thái lứa không ảnh hưởng đến bảng kê. Các khoản đã hủy không tính tổng nhưng vẫn xem được trong lịch sử; thao tác tạo, sửa và hủy được ghi vào lịch sử thay đổi dành cho admin.
- Xóa vĩnh viễn lứa không xóa khoản thu chi: liên kết lịch sử với lứa được đặt về `NULL`, còn khoản thu chi và tổng theo trại được giữ nguyên. Bản sao lưu JSON bao gồm bảng thu chi.
- Schema được migration tự động khi ứng dụng khởi động; cần sao lưu database trước khi triển khai.
- Kiểm thử giao diện bảng kê chạy độc lập. Kiểm thử API và quyền cần PostgreSQL cục bộ biệt lập và chỉ chạy khi cấu hình rõ `FATTENING_ARCHIVE_TEST_DATABASE_URL`.

## Cập nhật giao diện tóm tắt chi tiết lứa — 08/12/2026

- Thay phần tóm tắt dạng dòng chữ bằng bảng tổng quan ngày vào, số con, trọng lượng tại trại, ngày bán, tổng trọng lượng bán và cám; hiển thị công thức tăng trọng theo kg/bao.
- Ghi chú có nội dung ở các đợt bán đang hiệu lực, gồm trường hợp heo bệnh/chết, được nhắc lại ngay trong phần tóm tắt. Bản ghi bán đã hủy không xuất hiện trong phần này.
- Ẩn hoàn toàn các bản ghi cám đã hủy khỏi chi tiết lứa; tổng cám tiếp tục chỉ tính bản ghi đang hiệu lực.
- Kiểm tra giao diện và phép tính bằng `tests/fattening-batch-summary-ui.test.js` và `tests/fattening.test.js`.

## Theo dõi nhập kho cám Heo gột

- Thêm phiếu nhập cám ở cấp trại, mặc định 25 kg/bao; nhân viên thị trường phụ trách trại và admin có thể thêm, sửa hoặc hủy phiếu. Mỗi thay đổi có kiểm tra version và audit.
- Lượng ăn cám được nhập theo từng ngày trên lứa/chuồng; các bản ghi lịch sử có khoảng ngày được tính vào ngày bắt đầu khoảng đó, theo yêu cầu nghiệp vụ.
- Tồn tổng trại tính bằng tổng phiếu nhập còn hiệu lực trừ lượng cám ăn ở tất cả lứa, gồm lứa đã đóng/lưu trữ. Tồn âm được hiển thị rõ và không chặn nhập liệu để nhân viên có thể đối chiếu, bổ sung nhập kho lịch sử.
- Chi tiết cám thay cột “Ghi chú/Trạng thái” bằng tồn kho tổng trại sau các phát sinh trong ngày. Bản ghi nhập đã hủy không tính số dư; các bản ghi cám đã hủy vẫn ẩn khỏi chi tiết.
- Migration tự chạy khi ứng dụng khởi động; bảng phiếu nhập được đưa vào bản sao lưu PostgreSQL JSON.
- Kiểm tra bằng các bài kiểm thử tính tồn, giao diện và API trên PostgreSQL cô lập; migration tạo bảng mới chạy lặp hai lần thành công.

## Cải thiện kiểu chữ phân hệ Heo gột

- Chuẩn hóa tiêu đề các thẻ và khu vực chi tiết lứa bằng kiểu chữ sans-serif chuyên nghiệp, chữ in hoa, đậm hơn và phân cấp cỡ chữ rõ ràng.
- Tăng độ dễ đọc của nhãn biểu mẫu, tiêu đề bảng, thẻ chỉ số và tab; bổ sung khoảng cách/đường phân cách và điều chỉnh trên màn hình nhỏ.
- CSS chỉ áp dụng trong phân hệ Heo gột, không ảnh hưởng các màn hình khác.

## Tài khoản chủ trại

- Admin có thể tạo một tài khoản đăng nhập cho mỗi hồ sơ chủ trại đang hoạt động. Một hồ sơ chủ trại có thể gắn với nhiều trại ở các địa chỉ khác nhau.
- Tài khoản chủ trại chỉ đọc dữ liệu Heo gột của các trại gắn đúng hồ sơ; xem được danh sách lứa, báo cáo, Excel và bảng kê thu chi. Không có quyền thêm, sửa, hủy, xóa hoặc quản lý trại.
- API xác định phạm vi theo `farm_owners` liên kết với tài khoản, không tin cậy trại do trình duyệt gửi. Thay đổi vai trò hoặc hồ sơ liên kết thu hồi phiên đăng nhập cũ.
- Migration mở rộng role và liên kết tài khoản–hồ sơ theo cách idempotent. Test API giới hạn trại, nhiều trại và từ chối thao tác ghi nằm tại `tests/farm-owner-access.test.js`; cần PostgreSQL cục bộ biệt lập như các test tích hợp Heo gột khác.

## Mã lứa tự động

- Mã lứa mới tự tạo theo định dạng `DDMMYYYYC{số chuồng}`, ví dụ ngày nhập 03/12/2026 tại chuồng số 5 tạo mã `03122026C5`.
- Ngày nhập và chuồng là bắt buộc khi tạo lứa; cùng trại không thể tạo nhiều lứa trùng ngày nhập tại cùng chuồng. API tự sinh mã và không dùng mã do trình duyệt gửi.
- Đã kiểm tra hàm sinh mã và xem trước mã trên giao diện. Test API cần PostgreSQL cục bộ biệt lập tại `tests/fattening-batch-code.test.js`.
