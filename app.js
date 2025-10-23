// app.js
// ต้องโหลด qrious.min.js ก่อน (defer บน index.html)
// ฟีเจอร์:
// - แปลงลิงก์ -> QR
// - แสดงสถานะ
// - Modal popup สำเร็จ/ไม่สำเร็จ
// - บันทึก: ถ้าเบราว์เซอร์รองรับ showSaveFilePicker จะเปิดให้เลือกตำแหน่ง; ถ้าไม่ ให้ดาวน์โหลดปกติ (anchor download)
// - รีเซ็ตเมื่อกดตกลงใน popup หลังบันทึก
// - ป้องกันการเรียกบ่อย (rate limit) และ validate link


(() => {
  const linkInput = document.getElementById('linkInput');
  const convertBtn = document.getElementById('convertBtn');
  const saveBtn = document.getElementById('saveBtn');
  const downloadBtn = document.getElementById('downloadBtn');
  const resetBtn = document.getElementById('resetBtn');
  const statusEl = document.getElementById('status');
  const saveRow = document.getElementById('saveRow');

  const modal = document.getElementById('modal');
  const modalOk = document.getElementById('modalOk');
  const modalMessage = document.getElementById('modalMessage');
  const modalIcon = document.getElementById('modalIcon');

  const canvas = document.getElementById('qrCanvas');
  const ctx = canvas.getContext('2d');

  let qr = null;
  const MAX_PER_MINUTE = 30;
  const MIN_INTERVAL_MS = 700;
  let conversions = [];
  let lastConversion = 0;

  function setStatus(text, isError = false) {
    statusEl.textContent = `สถานะ: ${text}`;
    statusEl.style.color = isError ? '#ffb3b3' : '';
  }

  function showModal(message, success = true) {
    modalMessage.textContent = message;
    modalIcon.textContent = success ? '✅' : '⚠️';
    modal.setAttribute('aria-hidden', 'false');
  }
  function hideModal() {
    modal.setAttribute('aria-hidden', 'true');
  }

  modalOk.addEventListener('click', () => {
    hideModal();
    if (modalMessage.textContent.includes('บันทึกสำเร็จ')) {
      resetAll();
    }
  });

  function resetAll() {
    linkInput.value = '';
    setStatus('พร้อมใช้งาน');
    saveRow.style.display = 'none';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  resetBtn.addEventListener('click', resetAll);

  function sanitizeLink(raw) {
    if (!raw) return null;
    raw = raw.trim();
    const maybeProtocol = raw.match(/^[a-zA-Z]+:\/\//);
    if (!maybeProtocol) raw = 'https://' + raw;
    try {
      const u = new URL(raw);
      return u.href;
    } catch (e) {
      return null;
    }
  }

  function canConvert() {
    const now = Date.now();
    conversions = conversions.filter(t => now - t < 60000);
    if (conversions.length >= MAX_PER_MINUTE)
      return { ok: false, reason: 'เกินขีดจำกัด (มากเกินไปใน 1 นาที)' };
    if (now - lastConversion < MIN_INTERVAL_MS)
      return { ok: false, reason: 'กรุณารอเล็กน้อยก่อนแปลงอีกครั้ง' };
    return { ok: true };
  }

  // ✅ ปรับให้สร้าง QR ใหม่ทุกครั้ง แม้ลิ้งเดิม
  function generateQR(url) {
    const size = Math.min(360, Math.max(220, Math.floor(window.innerWidth * 0.48)));
    canvas.width = size;
    canvas.height = size;

    if (window.QRious) {
      // เคลียร์ค่าเก่าทุกครั้ง
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // เพิ่ม timestamp เพื่อให้ไม่ซ้ำกับลิ้งเดิม (ป้องกัน cache)
      const uniqueUrl = url + (url.includes('?') ? '&' : '?') + 't=' + new Date().getTime();

      qr = new QRious({
        element: canvas,
        value: uniqueUrl,
        size: size,
        level: 'H'
      });
      return true;
    } else {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#fff';
      ctx.font = '14px sans-serif';
      ctx.fillText('QR library not loaded', 10, 30);
      return false;
    }
  }

  function canvasToBlob(canvasEl, type = 'image/png', quality = 0.92) {
    return new Promise((res, rej) => {
      if (canvasEl.toBlob) {
        canvasEl.toBlob(b => {
          if (b) res(b);
          else rej(new Error('toBlob failed'));
        }, type, quality);
      } else {
        try {
          const dataURL = canvasEl.toDataURL(type, quality);
          const bstr = atob(dataURL.split(',')[1]);
          let n = bstr.length;
          const u8 = new Uint8Array(n);
          while (n--) u8[n] = bstr.charCodeAt(n);
          res(new Blob([u8], { type }));
        } catch (err) {
          rej(err);
        }
      }
    });
  }

  async function saveFileDialog(blob, suggestedName = 'qr.png') {
    if (window.showSaveFilePicker) {
      try {
        const opts = {
          suggestedName,
          types: [
            {
              description: 'PNG Image',
              accept: { 'image/png': ['.png'] }
            }
          ]
        };
        const handle = await window.showSaveFilePicker(opts);
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return { ok: true, method: 'fileSystem' };
      } catch (err) {
        return { ok: false, error: err.message || String(err) };
      }
    } else {
      try {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = suggestedName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        return { ok: true, method: 'download' };
      } catch (err) {
        return { ok: false, error: err.message || String(err) };
      }
    }
  }

  // 🔄 ปรับส่วน Convert button ให้ทำงานกับโค้ดใหม่
  convertBtn.addEventListener('click', async () => {
    const raw = linkInput.value;
    const clean = sanitizeLink(raw);
    if (!clean) {
      setStatus('ลิงก์ไม่ถูกต้อง — ตรวจสอบแล้วลองใหม่', true);
      showModal('ลิงก์ไม่ถูกต้อง หรือไม่สามารถทำความสะอาดลิงก์ได้', false);
      return;
    }

    const can = canConvert();
    if (!can.ok) {
      setStatus(can.reason, true);
      showModal(can.reason, false);
      return;
    }

    setStatus('กำลังแปลง... กรุณารอ');
    convertBtn.disabled = true;

    await new Promise(r => setTimeout(r, 300));

    const ok = generateQR(clean);
    lastConversion = Date.now();
    conversions.push(lastConversion);
    convertBtn.disabled = false;

    if (ok) {
      setStatus('แปลงสำเร็จ — เลือกบันทึกหรือดาวน์โหลดได้');
      showModal('สำเร็จ !', true);
      saveRow.style.display = 'flex';
    } else {
      setStatus('ไม่สามารถสร้าง QR ได้ (ไลบรารีไม่ถูกโหลด)', true);
      showModal('เกิดข้อผิดพลาดในการสร้าง QR', false);
    }
  });

  saveBtn.addEventListener('click', async () => {
    setStatus('กำลังเตรียมไฟล์สำหรับบันทึก...');
    try {
      const blob = await canvasToBlob(canvas, 'image/png');
      const now = new Date();
      const fname = `qrcode-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}.png`;
      const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);

      const result = await saveFileDialog(blob, fname);
      if (result.ok) {
        setStatus('บันทึกสำเร็จ');
        showModal('บันทึกสำเร็จ', true);
        if (isMobile && result.method === 'download' && !window.showSaveFilePicker) {
          setTimeout(() => showModal('บันทึกสำเร็จ — หากต้องการบันทึกลงแอพรูป ให้เปิดไฟล์ดาวน์โหลดแล้วเลือกบันทึกไปยัง "รูปภาพ"', true), 250);
        }
      } else {
        setStatus('บันทึกล้มเหลว: ' + (result.error || 'ไม่ทราบสาเหตุ'), true);
        showModal('บันทึกล้มเหลว: ' + (result.error || 'ไม่ทราบสาเหตุ'), false);
      }
    } catch (err) {
      setStatus('เกิดข้อผิดพลาดขณะบันทึก', true);
      showModal('เกิดข้อผิดพลาดขณะบันทึก: ' + (err.message || err), false);
    }
  });

  downloadBtn.addEventListener('click', async () => {
    try {
      const blob = await canvasToBlob(canvas, 'image/png');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'qrcode.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      setStatus('ดาวน์โหลดเริ่มแล้ว');
    } catch (err) {
      setStatus('ดาวน์โหลดล้มเหลว', true);
      showModal('ดาวน์โหลดล้มเหลว: ' + (err.message || err), false);
    }
  });

  linkInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') convertBtn.click();
  });

  setStatus('พร้อมใช้งาน');
})();
