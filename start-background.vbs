Set WshShell = CreateObject("WScript.Shell")

' สั่งรัน node server.js แบบซ่อนหน้าต่าง (0 = ซ่อน)
WshShell.Run "cmd /c node server.js", 0, false

' รอ 2 วินาทีเพื่อให้เซิร์ฟเวอร์เปิดเสร็จ
WScript.Sleep 2000

' เปิดเบราว์เซอร์ไปที่เว็บ
WshShell.Run "http://localhost:3000"
