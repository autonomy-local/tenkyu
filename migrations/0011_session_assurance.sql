-- セッションごとの認証の段階（#305）。既定は低い段階（'email'）。対面確認等で高い段階（'in_person'）になる
ALTER TABLE sessions ADD COLUMN assurance TEXT NOT NULL DEFAULT 'email';
