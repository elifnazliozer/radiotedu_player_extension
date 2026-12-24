# RadioTEDU Now Playing – Kurulum

1. WordPress yönetim paneli → Eklentiler → Yeni ekle → Eklenti yükle.
2. `dist/radiotedu-nowplaying-1.6.1.zip` dosyasını seç, yükle ve etkinleştir.
3. WP Fastest Cache önbelleğini temizle.

Kaldırmak için eklentiyi devre dışı bırakman yeterli; temada hiçbir dosya değişmez.

## Nasıl çalışır

- Masaüstünde çubuğun sağındaki ok ya da kapak resmi görünümü açar. Mobilde kapağa, şarkı adına veya "Detay"a dokunulur (temanın kendi mobil genişletilmiş görünümünün yerine geçer).
- Görünüm her açılışta ikiye bölünmüş gelir: solda kapak, sağda sözler (dik telefonda üstte ve altta). Ortadaki çizgi kenara sürüklenince diğer taraf tam ekran olur; kenarda kalan tutamak geri çekilir ya da tıklanınca çizgi ortaya döner.
- Lo-Fi, Classic, AI English, AI Français ve podcast'ler sözsüz olduğu için yalnızca kapakla açılır (JS dosyasındaki `NO_LYRICS` listesi).
- Fare 2 saniye durunca alttaki çubuk kayıp gizlenir, fare oynayınca ya da görünüm kapanınca geri gelir (JS dosyasındaki `IDLE_MS`). Dokunmatik cihazlarda çubuk hep durur.
- Kapatma: aşağı ok, Esc, tekrar kapağa tıklama, mobilde aşağı kaydırma.
- Arka plan: çalan istasyonun renkleri ekranda yavaşça gezer (JS dosyasındaki `STATION_COLORS`; yeni istasyon eklenince oraya bir satır eklenir, eklenmezse RadioTEDU kırmızısı kullanılır). Hareket yalnızca yayın çalarken sürer; cihazında "hareketi azalt" açık olanlarda sabit durur.
- Telefonda geri tuşu siteden çıkmaz, görünümü kapatır.
- Sözler LRCLIB'den gelir (temanın zaten kullandığı kaynak). Zamanlama `stations/{id}/live` yanıtındaki `track_started_at` değerine, yanıtın `Date` başlığına ve dinleyicinin yayının ne kadar gerisinde olduğuna dayanır (JS dosyasındaki `BURST_BITS`; yayın sunucusunun bağlanınca gönderdiği ön yükleme değişirse güncellenmeli).
- `track_started_at` sunucunun şarkıyı ilk gördüğü andır, bu yüzden sözler birkaç saniye kayabilir. Dinleyici o an söylenen satıra dokunarak düzeltir. Şarkının başlangıcı güvenilir değilse (istasyonu ilk açan kişi) hiçbir satır vurgulanmaz; bir satıra dokununca takip başlar.
- Senkron butonu şarkının yerini sunucudan yeniden alır ve söylenen satıra döner; sözler zaten şarkıyı izlerken basılırsa elle yapılan düzeltmeyi de sıfırlar.
- Bağlantı koparsa ya da sunucu yanıt vermezse görünüm kendiliğinden yeniden dener.
