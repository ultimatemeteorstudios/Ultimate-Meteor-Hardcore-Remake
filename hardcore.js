/*!
 * HARDCORE ENGINE v1.0
 * ---------------------------------------------------------
 * Basit, tek-dosyalık canvas oyunları için hafif bir motor.
 * "Ultimate Meteor" tarzı oyunlarda tekrar tekrar yazılan
 * kalıpları (canvas kurulumu, oyun döngüsü, dokunmatik
 * kontroller, çarpışma, patlama efektleri, ekran/menü
 * yönetimi, kayıt) tek bir yerde toplar.
 *
 * KULLANIM:
 *   <script src="hardcore.js"></script>
 *   <script>
 *     const engine = Hardcore.init({ canvas: 'gameCanvas' });
 *     ...
 *     engine.start({ update, draw });
 *   </script>
 *
 * Motor, global "Hardcore" nesnesi olarak tanımlanır.
 * Modül sistemi / build aracı gerekmez, tek <script> etiketi yeterlidir.
 * ---------------------------------------------------------
 */
(function (global) {
  'use strict';

  // =========================================================
  // YARDIMCI FONKSİYONLAR (Hardcore.util)
  // =========================================================
  const util = {
    rand(min, max) { return Math.random() * (max - min) + min; },
    randInt(min, max) { return Math.floor(util.rand(min, max + 1)); },
    clamp(v, min, max) { return Math.max(min, Math.min(max, v)); },
    dist(x1, y1, x2, y2) { return Math.hypot(x2 - x1, y2 - y1); },
    choice(arr) { return arr[Math.floor(Math.random() * arr.length)]; },
    lerp(a, b, t) { return a + (b - a) * t; }
  };

  // =========================================================
  // BASİT OLAY YAYINLAYICI (Hardcore.on / emit)
  // =========================================================
  function createEmitter() {
    const listeners = {};
    return {
      on(event, fn) {
        (listeners[event] = listeners[event] || []).push(fn);
        return () => this.off(event, fn);
      },
      off(event, fn) {
        if (!listeners[event]) return;
        listeners[event] = listeners[event].filter(f => f !== fn);
      },
      emit(event, data) {
        (listeners[event] || []).forEach(fn => fn(data));
      }
    };
  }

  // =========================================================
  // GİRİŞ YÖNETİMİ (Hardcore.input)
  // Klavye + dokunmatik/mouse "basılı tut" butonları
  // =========================================================
  function createInput() {
    const keys = new Set();
    const keyListeners = {};

    window.addEventListener('keydown', (e) => {
      keys.add(e.key);
      (keyListeners[e.key] || {}).down?.();
    });
    window.addEventListener('keyup', (e) => {
      keys.delete(e.key);
      (keyListeners[e.key] || {}).up?.();
    });

    function resolveEl(el) {
      return typeof el === 'string' ? document.getElementById(el) : el;
    }

    return {
      keys,
      isDown(key) { return keys.has(key); },

      // Belirli bir tuşa basma/bırakma anında callback tetikler
      onKey(key, onDown, onUp) {
        keyListeners[key] = { down: onDown, up: onUp };
      },

      // "Basılı tuttukça devam eden" butonlar için (sol/sağ hareket gibi)
      // touchstart/touchend + mousedown/mouseup hepsini bağlar.
      bindHold(el, onDown, onUp) {
        const node = resolveEl(el);
        if (!node) return;
        const start = (e) => { e.preventDefault(); onDown && onDown(e); };
        const end = (e) => { e.preventDefault(); onUp && onUp(e); };
        node.addEventListener('touchstart', start, { passive: false });
        node.addEventListener('touchend', end, { passive: false });
        node.addEventListener('touchcancel', end, { passive: false });
        node.addEventListener('mousedown', start);
        node.addEventListener('mouseup', end);
        node.addEventListener('mouseleave', end);
      },

      // Tek seferlik "dokun/tıkla" butonları için (ateş etme gibi)
      bindTap(el, onTap) {
        const node = resolveEl(el);
        if (!node) return;
        const fire = (e) => { e.preventDefault(); onTap && onTap(e); };
        node.addEventListener('touchstart', fire, { passive: false });
        node.addEventListener('mousedown', fire);
      }
    };
  }

  // =========================================================
  // GRUP / VARLIK (ENTITY) YÖNETİMİ (Hardcore.createGroup)
  // Mermi, meteor, güçlendirme, parçacık gibi listeler için
  // =========================================================
  function createGroup() {
    let items = [];
    return {
      list: items,
      add(item) { items.push(item); return item; },
      // update(dt, fn): fn içinde item.dead = true denirse eleman silinir
      update(dt, fn) {
        for (let i = items.length - 1; i >= 0; i--) {
          fn(items[i], i, dt);
          if (items[i].dead) items.splice(i, 1);
        }
      },
      forEach(fn) { items.forEach(fn); },
      draw(ctx, fn) { items.forEach(item => fn(ctx, item)); },
      clear() { items.length = 0; },
      get count() { return items.length; }
    };
  }

  // =========================================================
  // ÇARPIŞMA TESPİTİ (Hardcore.collide)
  // =========================================================
  const collide = {
    // a ve b: {x, y, r} (merkez + yarıçap)
    circles(a, b) {
      return util.dist(a.x, a.y, b.x, b.y) < (a.r + b.r);
    },
    // a ve b: {x, y, width, height} (sol-üst köşe)
    rects(a, b) {
      return a.x < b.x + b.width && a.x + a.width > b.x &&
             a.y < b.y + b.height && a.y + a.height > b.y;
    },
    // c: {x,y,r} daire, r2: {x,y,width,height} dikdörtgen
    circleRect(c, r2) {
      const closestX = util.clamp(c.x, r2.x, r2.x + r2.width);
      const closestY = util.clamp(c.y, r2.y, r2.y + r2.height);
      return util.dist(c.x, c.y, closestX, closestY) < c.r;
    }
  };

  // =========================================================
  // PARÇACIK / PATLAMA EFEKTLERİ (Hardcore.particles)
  // =========================================================
  function createParticleSystem() {
    const group = createGroup();
    return {
      explode(x, y, opts = {}) {
        const count = opts.count ?? 12;
        const color = opts.color ?? '#ffcc00';
        const speed = opts.speed ?? 3;
        const life = opts.life ?? 30; // kare (frame) cinsinden ömür
        const size = opts.size ?? 3;
        for (let i = 0; i < count; i++) {
          const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5;
          const v = util.rand(speed * 0.4, speed);
          group.add({
            x, y,
            vx: Math.cos(angle) * v,
            vy: Math.sin(angle) * v,
            life, maxLife: life,
            size: util.rand(size * 0.5, size),
            color
          });
        }
      },
      update(timeScale = 1) {
        group.update(1, (p) => {
          p.x += p.vx * timeScale;
          p.y += p.vy * timeScale;
          p.vx *= 0.96;
          p.vy *= 0.96;
          p.life -= timeScale;
          if (p.life <= 0) p.dead = true;
        });
      },
      draw(ctx) {
        group.draw(ctx, (ctx, p) => {
          ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        });
      },
      clear() { group.clear(); }
    };
  }

  // =========================================================
  // YILDIZ / UZAY ARKA PLANI (Hardcore.Starfield)
  // =========================================================
  class Starfield {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.count = opts.count ?? 100;
      this.color = opts.color ?? '#ffffff';
      this.speed = opts.speed ?? 2;
      this.stars = [];
      this.fill();
    }
    fill() {
      this.stars = [];
      for (let i = 0; i < this.count; i++) {
        this.stars.push({
          x: Math.random() * this.canvas.width,
          y: Math.random() * this.canvas.height,
          size: util.rand(0.5, 2),
          speed: util.rand(this.speed * 0.5, this.speed * 1.5)
        });
      }
    }
    update(timeScale = 1) {
      this.stars.forEach(star => {
        star.y += star.speed * timeScale;
        if (star.y > this.canvas.height) {
          star.y = 0;
          star.x = Math.random() * this.canvas.width;
        }
      });
    }
    draw(ctx) {
      ctx.fillStyle = this.color;
      this.stars.forEach(star => {
        ctx.globalAlpha = util.rand(0.4, 1);
        ctx.fillRect(star.x, star.y, star.size, star.size);
      });
      ctx.globalAlpha = 1;
    }
  }

  // =========================================================
  // EKRAN / ARAYÜZ YÖNETİMİ (Hardcore.ui)
  // Menü, duraklatma, oyun-sonu gibi id'li div'leri
  // göster/gizle ve HUD metinlerini güncelle
  // =========================================================
  const ui = {
    show(id, display = 'flex') {
      const el = document.getElementById(id);
      if (el) el.style.display = display;
    },
    hide(id) {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    },
    toggle(id, display = 'flex') {
      const el = document.getElementById(id);
      if (!el) return;
      el.style.display = (el.style.display === 'none' || !el.style.display) ? display : 'none';
    },
    text(id, value) {
      const el = document.getElementById(id);
      if (el) el.textContent = value;
    }
  };

  // =========================================================
  // KAYIT (Hardcore.storage) — localStorage sarmalayıcı
  // =========================================================
  const storage = {
    save(key, data) {
      try {
        localStorage.setItem(key, JSON.stringify(data));
        return true;
      } catch (e) {
        console.warn('Hardcore.storage.save başarısız:', e);
        return false;
      }
    },
    load(key, fallback = null) {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch (e) {
        console.warn('Hardcore.storage.load başarısız:', e);
        return fallback;
      }
    },
    clear(key) { localStorage.removeItem(key); }
  };

  // =========================================================
  // SES (Hardcore.sound) — çakışan sesleri klonlayarak çalar
  // =========================================================
  function createSound() {
    const bank = {};
    return {
      load(name, url) {
        bank[name] = new Audio(url);
        bank[name].preload = 'auto';
      },
      play(name, opts = {}) {
        const base = bank[name];
        if (!base) { console.warn(`Hardcore.sound: "${name}" yüklenmedi`); return; }
        const node = base.cloneNode();
        node.volume = opts.volume ?? 1;
        node.loop = opts.loop ?? false;
        node.play().catch(() => {});
        return node;
      },
      stopAll() {
        Object.values(bank).forEach(a => { a.pause(); a.currentTime = 0; });
      }
    };
  }

  // =========================================================
  // MOTOR ÇEKİRDEĞİ: canvas kurulumu + oyun döngüsü
  // =========================================================
  class Engine {
    constructor(opts) {
      this.canvas = typeof opts.canvas === 'string'
        ? document.getElementById(opts.canvas)
        : opts.canvas;
      if (!this.canvas) throw new Error('Hardcore.init: canvas bulunamadı');
      this.ctx = this.canvas.getContext('2d');

      this.fitMode = opts.fitMode || 'square'; // 'square' | 'fullscreen' | 'fixed'
      this.fixedWidth = opts.width;
      this.fixedHeight = opts.height;
      this.background = opts.background || '#000';

      this.paused = false;
      this.running = false;
      this._lastTime = 0;
      this._rafId = null;

      // Alt sistemler — her oyun bunları hazır bulur
      this.input = createInput();
      this.particles = createParticleSystem();
      this.ui = ui;
      this.storage = storage;
      this.sound = createSound();
      this.util = util;
      this.collide = collide;
      this.events = createEmitter();

      this._resize = this._resize.bind(this);
      window.addEventListener('resize', this._resize);
      this._resize();
    }

    _resize() {
      const c = this.canvas;
      if (this.fitMode === 'fixed') {
        c.width = this.fixedWidth;
        c.height = this.fixedHeight;
      } else if (this.fitMode === 'square') {
        const size = Math.min(window.innerWidth, window.innerHeight);
        c.width = size * 0.95;
        c.height = size * 0.95;
      } else { // fullscreen
        c.width = window.innerWidth;
        c.height = window.innerHeight;
      }
      this.events.emit('resize', { width: c.width, height: c.height });
    }

    createGroup() { return createGroup(); }
    createStarfield(opts) { return new Starfield(this.canvas, opts); }

    // update(dt, timeScale) ve draw(ctx) callback'leriyle döngüyü başlatır.
    // timeScale: 60 FPS'e göre normalize edilmiş hız çarpanı (orijinal
    // oyundaki gibi ~1.0 civarında), farklı frame hızlarında oyun
    // hızının sabit kalmasını sağlar.
    start({ update, draw }) {
      this._update = update || (() => {});
      this._draw = draw || (() => {});
      this.running = true;
      this._lastTime = performance.now();
      const loop = (now) => {
        if (!this.running) return;
        const dtMs = Math.min(now - this._lastTime, 100); // sekme koruması
        this._lastTime = now;
        const timeScale = dtMs / (1000 / 60);

        if (!this.paused) {
          this._update(dtMs / 1000, timeScale);
        }
        this.ctx.fillStyle = this.background;
        this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
        this._draw(this.ctx, timeScale);

        this._rafId = requestAnimationFrame(loop);
      };
      this._rafId = requestAnimationFrame(loop);
    }

    stop() {
      this.running = false;
      if (this._rafId) cancelAnimationFrame(this._rafId);
    }

    pause() { this.paused = true; this.events.emit('pause'); }
    resume() { this.paused = false; this.events.emit('resume'); }
    togglePause() { this.paused ? this.resume() : this.pause(); return this.paused; }
  }

  // =========================================================
  // DIŞA AÇILAN API
  // =========================================================
  const Hardcore = {
    version: '1.0.0',
    util,
    collide,
    init(opts) { return new Engine(opts); }
  };

  global.Hardcore = Hardcore;
})(window);
