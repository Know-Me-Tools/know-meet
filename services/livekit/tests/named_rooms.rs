//! Named rooms: same production router, disposable fake signing credentials.
mod common;
use axum::http::StatusCode;
use common::*;
use km_token_service::config::env;
use livekit_api::access_token::TokenVerifier;

async fn named(app: &axum::Router, room: &str, owner: &str) -> Reply {
    let mut post = Post::new("/api/meetings", serde_json::json!({"namedRoom": room}).to_string());
    post.forwarded_for = Some(owner);
    send(app, post.request()).await
}

#[tokio::test]
async fn named_room_is_stable_idempotent_recreated_and_narrowly_signed() {
    let room = "km-room-asset-planning";
    let first = app(&[(env::RATE_LIMIT_BURST, "100")]);
    let absent = request_token(&first, room, "Guest A", CLIENT_A).await;
    assert_eq!(absent.status, StatusCode::NOT_FOUND);
    assert!(!absent.carries_token());
    let (a, b) = tokio::join!(named(&first, room, CLIENT_A), named(&first, room, CLIENT_B));
    for result in [a, b] {
        assert_eq!(result.status, StatusCode::CREATED);
        assert_eq!(result.body["data"]["code"], room);
    }
    for (client, name) in [(CLIENT_A, "Guest A"), (CLIENT_B, "Guest B")] {
        let reply = request_token(&first, room, name, client).await;
        assert_eq!(reply.status, StatusCode::OK);
        let claims = TokenVerifier::with_api_key(FAKE_KEY, FAKE_SECRET)
            .verify(reply.body["data"]["token"].as_str().unwrap()).unwrap();
        assert_eq!(claims.video.room, room);
        assert!(claims.video.room_join);
        assert!(!claims.video.room_admin && !claims.video.room_create && !claims.video.room_list);
        assert_eq!(reply.body["data"]["expiresIn"], 600);
    }
    let restarted = app(&[]);
    let recreated = named(&restarted, room, CLIENT_B).await;
    assert_eq!(recreated.status, StatusCode::CREATED);
    assert_eq!(recreated.body["data"]["code"], room);
    assert_eq!(request_token(&restarted, room, "Guest B", CLIENT_B).await.status, StatusCode::OK);
}

#[tokio::test]
async fn named_creation_preserves_namespace_capacity_and_origin() {
    let app = app(&[(env::RATE_LIMIT_BURST, "100"), (env::MAX_STORED_CODES, "1")]);
    for raw in ["standup", "km-room-", "km-room-bad/slug", "km-abc-def", "km-room-A", "km-room-a--b", "km-room-💩"] {
        assert_eq!(named(&app, raw, CLIENT_A).await.status, StatusCode::BAD_REQUEST);
    }
    let mut foreign = Post::new("/api/meetings", r#"{"namedRoom":"km-room-planning"}"#);
    foreign.origin = Some(FOREIGN);
    assert_eq!(send(&app, foreign.request()).await.status, StatusCode::FORBIDDEN);
    assert_eq!(named(&app, "km-room-planning", CLIENT_B).await.status, StatusCode::CREATED);
    assert_eq!(named(&app, "km-room-planning", CLIENT_B).await.status, StatusCode::CREATED);
    // Same room succeeds without taking a second slot; a different room cannot exceed capacity.
    assert_eq!(named(&app, "km-room-other", CLIENT_A).await.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(request_token(&app, "km-abc-def", "A", CLIENT_A).await.status, StatusCode::NOT_FOUND);
}
