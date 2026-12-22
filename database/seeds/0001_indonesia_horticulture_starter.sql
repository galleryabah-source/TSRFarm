-- Starter crop catalog: Indonesia horticulture priority set.
-- These are editorial-review candidates, not approved prescriptive agronomy advice.
-- Re-runnable: existing crop and profile rows are not overwritten.
BEGIN;

INSERT INTO knowledge_sources(source_type,title,publisher,canonical_url,trust_tier,metadata)
VALUES
  ('research_institute','Plants of the World Online (POWO) and WCVP taxonomic backbone','Royal Botanic Gardens, Kew','https://powo.science.kew.org/about',1,'{"scope":"taxonomic backbone; verify each taxon record individually","license_note":"check reuse terms for each dataset"}'::jsonb),
  ('international_organization','FAO ECOCROP crop ecological requirements database','Food and Agriculture Organization of the United Nations','https://ecocrop.apps.fao.org/ecocrop/srv/en/home',1,'{"scope":"species-level ecological requirements; extract and cite per crop before publication"}'::jsonb),
  ('government','Panduan Teknis per Komoditas Hortikultura','Kementerian Pertanian Republik Indonesia','https://data.hortikultura.pertanian.go.id/jica/20250610_Panduan_Proyek_IJHOP4-2.pdf',1,'{"scope":"technical commodity guides; horticulture crops listed in section 5.1.6","language":"id"}'::jsonb)
ON CONFLICT (canonical_url) WHERE canonical_url IS NOT NULL
DO UPDATE SET last_checked_at = now(), updated_at = now();

CREATE TEMP TABLE seed_crop_profiles (
  code text PRIMARY KEY, name text, scientific_name text, family text, genus text,
  crop_group text, life_cycle text, growth_habit text, common_names text[],
  parts text[], uses text[], summary text, overview text, guide_locator text
) ON COMMIT DROP;

INSERT INTO seed_crop_profiles VALUES
('tomato','Tomat','Solanum lycopersicum L.','Solanaceae','Solanum','vegetable','annual','Herba/subsemak berbatang lemah; tipe tumbuh determinate atau indeterminate bervariasi.','{tomat,tomato}','{buah}','{pangan,sayuran}','Tanaman hortikultura penghasil buah yang dikonsumsi segar maupun diolah. Nama lama yang sering dijumpai dalam literatur adalah Lycopersicon esculentum Mill.','Budidaya mencakup pemilihan varietas, persemaian, pindah tanam, penopangan sesuai tipe tumbuh, pengelolaan air dan hara, pemantauan OPT, serta panen berdasarkan tingkat kematangan. Detail teknis harus disesuaikan varietas dan agroekosistem.','Panduan teknis tentang tomat; bagian 5.1.6'),
('chili-pepper','Cabai merah','Capsicum annuum L.','Solanaceae','Capsicum','vegetable','variable','Herba atau semak kecil; umumnya dibudidayakan sebagai tanaman semusim.','{cabai,cabe,cabai merah,red chili,hot pepper}','{buah}','{pangan,bumbu}','Kelompok cabai budidaya dengan variasi bentuk, ukuran dan tingkat kepedasan buah. Nama spesies perlu dibedakan dari cabai rawit dan spesies Capsicum lainnya.','Budidaya meliputi persemaian, pengelolaan pertumbuhan vegetatif dan generatif, drainase, pemantauan trips, kutu daun, lalat buah serta penyakit virus dan layu. Pengendalian mengikuti prinsip PHT dan label produk yang berlaku.','Panduan budidaya dasar cabai; bagian 5.1.6'),
('cucumber','Mentimun','Cucumis sativus L.','Cucurbitaceae','Cucumis','vegetable','annual','Tanaman merambat atau menjalar dengan sulur.','{mentimun,timun,cucumber}','{buah muda}','{pangan,sayuran}','Tanaman sayuran buah dari famili Cucurbitaceae yang dipanen terutama pada fase buah muda.','Memerlukan rambatan atau ruang menjalar, pengelolaan air stabil, penyerbukan yang memadai dan panen berkala sesuai ukuran pasar. Risiko penyakit daun dan busuk buah dipengaruhi kelembapan serta sanitasi.','Panduan teknis tentang timun; bagian 5.1.6'),
('eggplant','Terung','Solanum melongena L.','Solanaceae','Solanum','vegetable','annual','Herba atau semak pendek yang dapat tumbuh lebih dari satu musim di iklim hangat.','{terung,terong,eggplant,aubergine}','{buah}','{pangan,sayuran}','Tanaman sayuran buah dari genus Solanum dengan keragaman bentuk dan warna buah.','Pengelolaan meliputi persemaian, pemindahan, pemeliharaan tajuk, pengairan, pemantauan penggerek buah dan pucuk serta panen bertahap.','Panduan teknis tentang nasu/terung; bagian 5.1.6'),
('melon','Melon','Cucumis melo L.','Cucurbitaceae','Cucumis','fruit','annual','Tanaman merambat dengan sulur; dapat dibudidayakan di lahan terbuka atau sistem terlindung.','{melon,melons}','{buah}','{pangan,buah segar}','Tanaman buah semusim dengan kelompok kultivar yang beragam dalam aroma, tekstur, jaring kulit dan karakter rasa.','Keberhasilan produksi dipengaruhi pemilihan kultivar, penyerbukan, pengaturan beban buah, air dan hara, serta pemantauan kematangan. Parameter teknis harus mengikuti tipe melon dan sistem produksi.','Panduan teknis tentang melon; bagian 5.1.6'),
('watermelon','Semangka','Citrullus lanatus (Thunb.) Matsum. & Nakai','Cucurbitaceae','Citrullus','fruit','annual','Tanaman merambat menjalar dengan sulur.','{semangka,watermelon}','{buah}','{pangan,buah segar}','Tanaman buah semusim yang menghasilkan buah berdaging dengan variasi warna daging, ukuran dan karakter biji.','Budidaya memerlukan lahan dengan drainase baik, pengelolaan air dan penyerbukan, serta penentuan kematangan panen berdasarkan ciri varietas dan buah.','Panduan teknis tentang semangka; bagian 5.1.6'),
('pumpkin','Labu kuning','Cucurbita moschata Duchesne','Cucurbitaceae','Cucurbita','vegetable','annual','Tanaman merambat atau menjalar; beberapa kultivar tumbuh lebih kompak.','{labu kuning,waluh,pumpkin,butternut squash}','{buah}','{pangan,sayuran}','Tanaman Cucurbita yang dimanfaatkan buah matang sebagai bahan pangan; nama lokal dapat merujuk pada beberapa spesies labu.','Perlu identifikasi spesies atau kultivar secara tepat. Pengelolaan mencakup ruang rambat, penyerbukan, kesehatan daun dan pemanenan buah matang.','Panduan teknis tentang kabocha/labu; bagian 5.1.6'),
('broccoli','Brokoli','Brassica oleracea var. italica Plenck','Brassicaceae','Brassica','vegetable','annual','Herba tegak; bagian yang dipanen adalah kumpulan kuncup bunga yang belum mekar.','{brokoli,broccoli}','{bunga muda,batang,daun muda}','{pangan,sayuran}','Kelompok tanaman Brassica yang dikembangkan untuk kepala bunga berwarna hijau.','Kualitas kepala bunga sensitif terhadap suhu, umur tanaman dan kecukupan air serta hara. Panen dilakukan saat kepala kompak sebelum bunga membuka.','Panduan teknis brokoli dan kembang kol; bagian 5.1.6'),
('cauliflower','Kembang kol','Brassica oleracea var. botrytis L.','Brassicaceae','Brassica','vegetable','annual','Herba tegak dengan massa bunga termodifikasi yang dipanen sebelum mekar.','{kembang kol,kol bunga,cauliflower}','{kepala bunga}','{pangan,sayuran}','Tanaman Brassica yang dibudidayakan untuk kepala bunga berwarna putih atau warna lain pada kultivar tertentu.','Pembentukan kepala dipengaruhi suhu, umur bibit, air dan nutrisi. Waktu panen serta perlindungan kepala mengikuti karakter kultivar.','Panduan teknis brokoli dan kembang kol; bagian 5.1.6'),
('cabbage','Kubis','Brassica oleracea var. capitata L.','Brassicaceae','Brassica','vegetable','biennial','Herba roset; membentuk krop padat dari daun yang saling menutup.','{kubis,kol,cabbage}','{daun}','{pangan,sayuran}','Tanaman sayuran daun yang membentuk krop; terdapat tipe kubis putih, merah dan kelompok kultivar lainnya.','Pengelolaan mencakup persemaian, pemindahan, ketersediaan air, pembentukan krop, pemantauan ulat daun dan penyakit busuk. Panen ketika krop mencapai kepadatan dan ukuran pasar.','Panduan teknis tentang kubis dan sawi; bagian 5.1.6'),
('lettuce','Selada','Lactuca sativa L.','Asteraceae','Lactuca','vegetable','annual','Herba roset; tipe daun, romaine dan head lettuce memiliki arsitektur berbeda.','{selada,lettuce}','{daun}','{pangan,sayuran daun}','Sayuran daun dengan kelompok kultivar beragam, termasuk loose-leaf, romaine dan crisphead.','Kualitas daun dipengaruhi suhu, air, intensitas cahaya dan kebersihan panen. Pilih kultivar sesuai lingkungan; suhu tinggi dapat mempercepat bolting pada tipe rentan.','Panduan teknis tentang selada; bagian 5.1.6'),
('carrot','Wortel','Daucus carota subsp. sativus (Hoffm.) Arcang.','Apiaceae','Daucus','root_tuber','biennial','Herba roset dengan akar tunggang membesar sebagai organ panen.','{wortel,carrot}','{akar}','{pangan,sayuran akar}','Tanaman sayuran akar yang dikembangkan untuk pembesaran akar penyimpan dengan warna dan bentuk yang bervariasi.','Struktur tanah, kedalaman olah, drainase dan konsistensi kelembapan berpengaruh pada bentuk akar. Hindari pemadatan dan batuan yang menghambat perkembangan akar.','Panduan teknis tentang wortel; bagian 5.1.6'),
('common-bean','Buncis','Phaseolus vulgaris L.','Fabaceae','Phaseolus','legume','annual','Tipe tumbuh tegak/bush atau merambat/pole bergantung kultivar.','{buncis,common bean,green bean,french bean}','{polong muda,biji}','{pangan,sayuran,legum}','Legum pangan dengan kultivar yang dipanen sebagai polong muda atau biji kering.','Identifikasi tipe tumbuh menentukan kebutuhan rambatan dan jarak tanam. Perhatikan drainase, kesehatan akar, nodulasi, serta pemetikan polong pada ukuran pasar.','Panduan teknis tentang buncis; bagian 5.1.6'),
('shallot','Bawang merah','Allium cepa L. Aggregatum Group','Amaryllidaceae','Allium','vegetable','biennial','Herba berumbi; umumnya diperbanyak melalui umbi atau benih botani.','{bawang merah,shallot}','{umbi,daun}','{pangan,bumbu}','Komoditas Allium pembentuk umbi majemuk yang penting sebagai bumbu masakan di Indonesia. Nama kelompok budidaya dan bahan tanam perlu dicatat secara konsisten.','Budidaya sangat dipengaruhi mutu bahan tanam, drainase, fotoperiode, pengelolaan air dan penyakit umbi/daun. Kalender tanam dan rekomendasi teknis bersifat spesifik wilayah.','Panduan teknis tentang bawang merah; bagian 5.1.6'),
('potato','Kentang','Solanum tuberosum L.','Solanaceae','Solanum','root_tuber','annual','Herba semusim yang membentuk stolon dan umbi batang.','{kentang,potato}','{umbi}','{pangan,umbi}','Tanaman pangan penghasil umbi batang yang berkembang pada stolon di bawah permukaan tanah.','Mutu benih umbi, suhu, pembumbunan, air dan pengelolaan penyakit daun menentukan hasil. Gunakan benih sehat dan panduan spesifik dataran serta varietas.','Panduan teknis budidaya kentang; bagian 5.1.6'),
('guava','Jambu biji','Psidium guajava L.','Myrtaceae','Psidium','fruit','perennial','Pohon atau perdu berkayu yang dapat dipangkas dan dibentuk.','{jambu biji,jambu kristal,guava}','{buah,daun}','{pangan,buah segar}','Tanaman buah tahunan. Jambu kristal merupakan tipe/kultivar budidaya dalam spesies Psidium guajava, bukan spesies botani terpisah.','Pengelolaan kebun meliputi pembentukan tajuk, pemangkasan, sanitasi buah, pembungkusan bila diterapkan, pengendalian lalat buah dan pemanenan sesuai kematangan.','Panduan teknis tentang jambu kristal; bagian 5.1.6'),
('sweet-pepper','Paprika','Capsicum annuum L. (Grossum Group)','Solanaceae','Capsicum','vegetable','variable','Herba atau semak kecil; umumnya dibudidayakan sebagai tanaman semusim.','{paprika,bell pepper,sweet pepper}','{buah}','{pangan,sayuran}','Kelompok paprika merupakan kelompok kultivar Capsicum annuum dengan buah relatif besar dan rasa umumnya tidak pedas.','Produksi sering dilakukan pada sistem terlindung. Pengelolaan suhu, penyerbukan, penopangan, air dan nutrisi perlu mengikuti kultivar dan sistem hidroponik atau media tanah.','Panduan teknis tentang piman/paprika; bagian 5.1.6'),
('spinach','Bayam','Amaranthus tricolor L.','Amaranthaceae','Amaranthus','vegetable','annual','Herba tegak dengan daun yang dipanen pada fase vegetatif.','{bayam,amaranth,red spinach}','{daun,pucuk muda}','{pangan,sayuran daun}','Sayuran daun lokal; nama bayam dapat merujuk pada beberapa spesies Amaranthus sehingga identifikasi spesies perlu dipastikan saat pengumpulan data.','Panen umumnya dilakukan pada fase vegetatif. Ketersediaan air, kesuburan tanah, kebersihan lahan dan interval panen harus disesuaikan jenis serta tujuan pasar.','Kandidat komoditas; perlu sumber spesies dan panduan budidaya tersendiri');

INSERT INTO crops(code,name,scientific_name,description)
SELECT code,name,scientific_name,summary FROM seed_crop_profiles
ON CONFLICT (code) DO NOTHING;

INSERT INTO crop_profiles(
  crop_id,family,genus,accepted_scientific_name,taxonomic_authority,taxonomic_status,
  crop_group,life_cycle,growth_habit,common_names,edible_or_useful_parts,use_categories,
  profile_summary,cultivation_overview,content_status,offline_content
)
SELECT c.id,s.family,s.genus,s.scientific_name,'POWO/WCVP; species-level validation pending','needs_review',
       s.crop_group,s.life_cycle,s.growth_habit,s.common_names,s.parts,s.uses,
       s.summary,s.overview,'editorial_review',
       jsonb_build_object(
         'language','id',
         'content_scope','starter botanical and crop identity profile',
         'limitations','Not a crop-specific production prescription. Quantitative agronomy, cultivar details and regional recommendations require further source review.',
         'seed_batch','ID-HORTICULTURE-STARTER-01',
         'guide_locator',s.guide_locator
       )
FROM seed_crop_profiles s
JOIN crops c ON c.code=s.code
ON CONFLICT (crop_id) DO NOTHING;

INSERT INTO crop_profile_sources(crop_id,source_id,source_role,locator,evidence_note,verified)
SELECT c.id,ks.id,'taxonomy_backbone','POWO/WCVP backbone',
       'General taxonomic backbone source. Exact species page, synonymy and accepted-name status must be checked before publication.',false
FROM seed_crop_profiles s
JOIN crops c ON c.code=s.code
JOIN knowledge_sources ks ON ks.canonical_url='https://powo.science.kew.org/about'
ON CONFLICT DO NOTHING;

INSERT INTO crop_profile_sources(crop_id,source_id,source_role,locator,evidence_note,verified)
SELECT c.id,ks.id,'ecological_reference','FAO ECOCROP species lookup',
       'Candidate ecological reference; species-specific parameters have not yet been extracted or validated.',false
FROM seed_crop_profiles s
JOIN crops c ON c.code=s.code
JOIN knowledge_sources ks ON ks.canonical_url='https://ecocrop.apps.fao.org/ecocrop/srv/en/home'
ON CONFLICT DO NOTHING;

INSERT INTO crop_profile_sources(crop_id,source_id,source_role,locator,evidence_note,verified)
SELECT c.id,ks.id,'cultivation_guide',s.guide_locator,
       CASE WHEN s.guide_locator LIKE 'Panduan teknis%' OR s.guide_locator LIKE 'Panduan budidaya%'
         THEN 'Commodity locator from the cited Ministry of Agriculture technical guide; extract exact page/content and review before publication.'
         ELSE 'No matching commodity chapter identified in this guide; additional species-specific source required.'
       END,false
FROM seed_crop_profiles s
JOIN crops c ON c.code=s.code
JOIN knowledge_sources ks
  ON ks.canonical_url='https://data.hortikultura.pertanian.go.id/jica/20250610_Panduan_Proyek_IJHOP4-2.pdf'
ON CONFLICT DO NOTHING;

COMMIT;
