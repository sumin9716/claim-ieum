"""RDS·S3·비밀값."""
import json

from conftest import dumps, one, resources


def test_rds_private_encrypted_pg16_backups(main_json):
    _, db = one(main_json, "AWS::RDS::DBInstance")
    p = db["Properties"]
    assert p["PubliclyAccessible"] is False
    assert p["StorageEncrypted"] is True
    assert p["Engine"] == "postgres"
    assert str(p["EngineVersion"]).startswith("16")
    assert p["BackupRetentionPeriod"] >= 7
    assert p["DeletionProtection"] is True
    assert db["DeletionPolicy"] == "Snapshot"
    # 비밀번호는 Secrets Manager 동적 참조로만
    assert "{{resolve:secretsmanager:" in dumps(p["MasterUserPassword"])
    assert "MasterUsername" in p


def test_rds_in_isolated_subnets_only(main_json):
    _, grp = one(main_json, "AWS::RDS::DBSubnetGroup")
    ids = [s["Ref"] for s in grp["Properties"]["SubnetIds"]]
    assert ids and all("isolated" in i for i in ids)


def test_rds_forces_tls(main_json):
    _, pg = one(main_json, "AWS::RDS::DBParameterGroup")
    assert pg["Properties"]["Parameters"]["rds.force_ssl"] == "1"


def test_docs_bucket_private_encrypted_tls_versioned(main_json):
    name, b = one(main_json, "AWS::S3::Bucket", "DocsBucket")
    p = b["Properties"]
    assert p["PublicAccessBlockConfiguration"] == {
        "BlockPublicAcls": True, "BlockPublicPolicy": True, "IgnorePublicAcls": True, "RestrictPublicBuckets": True,
    }
    assert p["BucketEncryption"]["ServerSideEncryptionConfiguration"][0]["ServerSideEncryptionByDefault"]["SSEAlgorithm"] == "AES256"
    assert p["VersioningConfiguration"]["Status"] == "Enabled"
    rules = {r["Id"]: r for r in p["LifecycleConfiguration"]["Rules"]}
    assert rules["expire-noncurrent"]["NoncurrentVersionExpiration"]["NoncurrentDays"] == 30
    assert b["DeletionPolicy"] == "Retain"
    _, pol = one(main_json, "AWS::S3::BucketPolicy")
    deny = [s for s in pol["Properties"]["PolicyDocument"]["Statement"] if s["Effect"] == "Deny"]
    assert any(s["Condition"] == {"Bool": {"aws:SecureTransport": "false"}} for s in deny)


def test_database_url_secrets_are_assembled_by_dynamic_reference(main_json):
    for prefix, user in (("WebDatabaseUrl", "claim_app"), ("OpsDatabaseUrl", "claim_ops")):
        _, s = one(main_json, "AWS::SecretsManager::Secret", prefix)
        text = dumps(s["Properties"]["SecretString"])
        assert f"postgresql://{user}:" in text
        assert "{{resolve:secretsmanager:" in text and ":SecretString:password::}}" in text
        assert "sslmode=verify-full" in text and "sslrootcert=/etc/ssl/certs/rds-global-bundle.pem" in text


def test_token_secrets_are_generated_not_literal(main_json):
    secrets = resources(main_json, "AWS::SecretsManager::Secret")
    names = {v["Properties"].get("Name") for v in secrets.values()}
    for n in ("claim-ieum/OPS_SERVICE_TOKEN", "claim-ieum/web/INTERNAL_TICK_TOKEN", "claim-ieum/web/DEMO_OPERATOR_TOKEN",
              "claim-ieum/web/LOG_SALT", "claim-ieum/ops/DJANGO_SECRET_KEY", "claim-ieum/ops/OPS_ADMIN_PASSWORD"):
        assert n in names
    for v in secrets.values():
        p = v["Properties"]
        assert "GenerateSecretString" in p or "{{resolve:secretsmanager:" in dumps(p.get("SecretString"))


def test_no_plaintext_secret_material_in_template(main_json):
    text = json.dumps(main_json)
    assert "Bearer tok" not in text
    # 환경변수(평문 namespace)에 비밀 이름이 없다 — test_beanstalk 이 자세히 본다
    assert "password=" not in text.lower()
