-- E2: Indonesian staple food crops and legumes.
-- Candidate identity profiles only; all records remain in editorial review.
-- No quantitative agronomy prescription is included. Re-runnable and non-destructive.
BEGIN;

INSERT INTO knowledge_sources(source_type,title,publisher,canonical_url,trust_tier,metadata)
VALUES
 ('government','Kepmentan 104/KPTS/HK.140/M/2/2020 — Komoditas Binaan Kementerian Pertanian','Kementerian Pertanian Republik Indonesia','https://peraturan.bpk.go.id/Home/Download/155037/Kepmentan%20Nomor%20104%20Tahun%202020.pdf',1,'{"scope":"official Indonesian commodity list and botanical names; confirm current legal status and amendments before regulatory use","language":"id"}'::jsonb),
 ('international_organization','FAO ECOCROP crop database','Food and Agriculture Organization of the United Nations','https://ecocrop.apps.fao.org/ecocrop/srv/en/cropListDetails',1,'{"scope":"crop identity and ecological data; exact species records and parameters require per-crop extraction","license_note":"check reuse terms"}'::jsonb)
ON CONFLICT (canonical_url) WHERE canonical_url IS NOT NULL
DO UPDATE SET last_checked_at=now(),updated_at=now();

CREATE TEMP TABLE seed_e2 (
 code text PRIMARY KEY, name text, scientific_name text, family text, genus text,
 crop_group text, life_cycle text, growth_habit text, common_names text[],
 parts text[], uses text[], summary text, overview text, locator text
) ON COMMIT DROP;

INSERT INTO seed_e2 VALUES
('rice','Padi','Oryza sativa L.','Poaceae','Oryza','cereal','annual','Rumput semusim yang tumbuh tegak; habitus dan respons genangan bergantung varietas serta sistem budidaya.','{padi,beras,rice,wet rice,upland rice}','{biji,bulir}','{pangan,serealia}','Tanaman serealia utama Indonesia. Padi mencakup keragaman varietas dan sistem produksi sawah irigasi, tadah hujan, rawa, serta gogo.','Profil identitas komoditas. Siklus budidaya, kebutuhan air, pemupukan, pengendalian organisme pengganggu dan waktu panen harus diturunkan dari varietas, ekosistem dan rekomendasi wilayah yang tervalidasi.','Kepmentan 104/2020, Lampiran A, Direktorat Jenderal Tanaman Pangan; FAO ECOCROP: Oryza sativa'),
('maize','Jagung','Zea mays L.','Poaceae','Zea','cereal','annual','Rumput semusim berbatang tegak dengan bunga jantan dan betina terpisah pada satu tanaman.','{jagung,maize,corn}','{biji,jagung muda}','{pangan,pakan,industri,serealia}','Tanaman serealia dengan pemanfaatan biji untuk pangan, pakan dan bahan baku industri. Tipe varietas antara lain komposit, hibrida dan tipe khusus.','Profil identitas komoditas. Kerapatan tanam, kebutuhan air dan hara, waktu tanam, pengendalian gulma serta panen bergantung varietas, tujuan produksi dan kondisi lahan.','Kepmentan 104/2020, Lampiran A, Palawija; FAO crop references: Zea mays'),
('cassava','Singkong','Manihot esculenta Crantz','Euphorbiaceae','Manihot','root_tuber','perennial','Perdu berkayu yang umumnya dipanen sebagai tanaman semusim atau berumur pendek melalui pembesaran akar penyimpan.','{singkong,ketela pohon,ubi kayu,cassava,manioc,tapioca}','{akar penyimpan,daun}','{pangan,pakan,industri,pati}','Tanaman umbi akar tropis yang dimanfaatkan untuk pangan dan bahan baku pati serta industri. Kandungan senyawa sianogenik berbeda antar genotipe dan bagian tanaman.','Profil identitas komoditas. Pengolahan pascapanen dan penanganan bahan pangan harus memperhatikan prosedur pengurangan senyawa sianogenik. Rekomendasi varietas, jarak tanam dan panen bersifat lokal.','FAO plant name index: Manihot esculenta; exact Indonesian commodity listing requires cross-check'),
('sweet-potato','Ubi jalar','Ipomoea batatas (L.) Lam.','Convolvulaceae','Ipomoea','root_tuber','perennial','Tanaman herba menjalar dengan batang merambat; akar adventif tertentu membesar menjadi umbi penyimpan.','{ubi jalar,ketela rambat,sweet potato,camote}','{umbi akar,daun muda}','{pangan,pakan}','Tanaman pangan penghasil umbi akar dengan variasi warna kulit dan daging, bentuk, tekstur serta tujuan pemanfaatan.','Profil identitas komoditas. Bahan tanam, kondisi tanah, pembentukan umbi, pengelolaan gulma dan umur panen harus disesuaikan varietas dan lingkungan.','FAO plant name index: Ipomoea batatas; crop identity reference'),
('soybean','Kedelai','Glycine max (L.) Merr.','Fabaceae','Glycine','legume','annual','Herba tegak semusim; membentuk polong yang berisi biji.','{kedelai,soybean,soya bean}','{biji,pucuk}','{pangan,pakan,industri,legum}','Legum biji-bijian penting sebagai sumber protein dan minyak nabati. Kedelai memiliki keragaman varietas dengan perbedaan umur, ukuran biji dan adaptasi.','Profil identitas komoditas. Inokulasi, nodulasi, fotoperiode, air pada fase reproduktif, hara dan waktu panen harus dinilai sesuai varietas dan lokasi.','Kepmentan 104/2020, Lampiran A, Kacang-kacangan; FAO plant name index: Glycine max'),
('peanut','Kacang tanah','Arachis hypogaea L.','Fabaceae','Arachis','legume','annual','Herba semusim; setelah pembuahan, ginofor berkembang ke dalam tanah dan polong terbentuk di bawah permukaan.','{kacang tanah,peanut,groundnut}','{biji,polong}','{pangan,minyak nabati,legum}','Legum penghasil polong bawah tanah yang dimanfaatkan sebagai pangan dan sumber minyak. Mutu hasil dipengaruhi varietas, kondisi pengisian polong dan penanganan pascapanen.','Profil identitas komoditas. Struktur tanah, pembumbunan alami, kelembapan, nutrisi kalsium pada zona polong dan pengeringan pascapanen memerlukan rekomendasi spesifik wilayah.','Kepmentan 104/2020, Lampiran A, Kacang-kacangan; FAO plant name index: Arachis hypogaea'),
('mung-bean','Kacang hijau','Vigna radiata (L.) R.Wilczek','Fabaceae','Vigna','legume','annual','Herba semusim tegak atau agak menyebar; polong berkembang di atas tajuk.','{kacang hijau,mung bean,green gram}','{biji,pucuk muda}','{pangan,legum}','Legum berumur relatif pendek yang bijinya digunakan untuk pangan, kecambah dan bahan olahan.','Profil identitas komoditas. Varietas, umur panen, keserempakan masak, drainase dan pengelolaan hama polong harus disesuaikan sistem tanam dan wilayah.','Kepmentan 104/2020, Lampiran A, Kacang-kacangan; FAO ECOCROP: Vigna radiata'),
('sorghum','Sorgum','Sorghum bicolor (L.) Moench','Poaceae','Sorghum','cereal','annual','Rumput serealia semusim dengan malai terminal; tinggi tanaman dan karakter biji bervariasi antar varietas.','{sorgum,sorghum,grain sorghum}','{biji,batang,daun}','{pangan,pakan,pemanis,industri,serealia}','Serealia yang dapat dimanfaatkan untuk biji, hijauan dan batang. Kelompok sorgum mencakup tipe pangan, pakan dan tipe manis.','Profil identitas komoditas. Pemanfaatan batang dan daun perlu memperhatikan umur tanaman serta potensi senyawa antinutrisi pada kondisi tertentu; panduan teknis wajib spesifik varietas dan tujuan produksi.','FAO plant name index: Sorghum bicolor; Kepmentan 104/2020 lists Sorghum spp.');

INSERT INTO crops(code,name,scientific_name,description)
SELECT code,name,scientific_name,summary FROM seed_e2
ON CONFLICT (code) DO NOTHING;

INSERT INTO crop_profiles(
 crop_id,family,genus,accepted_scientific_name,taxonomic_authority,taxonomic_status,
 crop_group,life_cycle,growth_habit,common_names,edible_or_useful_parts,use_categories,
 profile_summary,cultivation_overview,content_status,offline_content
)
SELECT c.id,s.family,s.genus,s.scientific_name,
 'Kepmentan/FAO candidate references; exact taxon record review pending','needs_review',
 s.crop_group,s.life_cycle,s.growth_habit,s.common_names,s.parts,s.uses,
 s.summary,s.overview,'editorial_review',
 jsonb_build_object('language','id','content_scope','crop identity starter profile',
 'seed_batch','ID-STAPLES-LEGUMES-E2',
 'limitations','Not a regional cultivation prescription. Taxonomy, source locators, varieties and quantitative agronomy require expert review.',
 'source_locator',s.locator)
FROM seed_e2 s JOIN crops c ON c.code=s.code
ON CONFLICT (crop_id) DO NOTHING;

INSERT INTO crop_profile_sources(crop_id,source_id,source_role,locator,evidence_note,verified)
SELECT c.id,ks.id,'species_taxonomy',s.locator,
 'Official Indonesian commodity list or FAO crop index is a candidate identity source; exact accepted taxon and current source record must be verified before publication.',false
FROM seed_e2 s JOIN crops c ON c.code=s.code
JOIN knowledge_sources ks ON ks.canonical_url='https://peraturan.bpk.go.id/Home/Download/155037/Kepmentan%20Nomor%20104%20Tahun%202020.pdf'
WHERE s.code IN ('rice','maize','soybean','peanut','mung-bean')
ON CONFLICT DO NOTHING;

INSERT INTO crop_profile_sources(crop_id,source_id,source_role,locator,evidence_note,verified)
SELECT c.id,ks.id,'ecological_reference',s.locator,
 'FAO crop index/identity reference; ecological requirements have not been extracted or validated for this profile.',false
FROM seed_e2 s JOIN crops c ON c.code=s.code
JOIN knowledge_sources ks ON ks.canonical_url='https://ecocrop.apps.fao.org/ecocrop/srv/en/cropListDetails'
ON CONFLICT DO NOTHING;

COMMIT;
