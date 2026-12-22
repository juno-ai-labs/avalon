use rally::types::{Agent, CreateSessionRequest, Participant};
// docs:start update
use rally::types::{Budget, UpdateSessionRequest};
// docs:end
// docs:start put-participant
use rally::types::PutParticipantRequest;
// docs:end
// docs:start list
use rally::types::ListEventsQuery;
// docs:end

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    let client = rally::Client::new()?;
    let request = CreateSessionRequest::new(Agent::new("deepseek/deepseek-v4.1-flash-1214"))
        .with_participants([Participant::new("p_maya", "Maya")]);
    let session_id = client.sessions().create(&request).await?.id;

    // docs:start retrieve
    let session = client.sessions().retrieve(&session_id).await?;
    println!("{} {}", session.status, session.usage.cost);
    // docs:end

    // docs:start update
    let updated = client
        .sessions()
        .update(
            &session_id,
            &UpdateSessionRequest { budget: Some(Some(Budget { limit: 5.0 })), ..Default::default() },
        )
        .await?;
    println!("budget: {}", updated.session.budget.unwrap().limit);
    // docs:end

    // docs:start put-participant
    let ines = client
        .sessions()
        .participants(&session_id)
        .put("p_ines", &PutParticipantRequest::new("Ines"))
        .await?;
    println!("joined: {}", ines.participant.name);
    // docs:end

    // docs:start remove-participant
    let left = client.sessions().participants(&session_id).delete("p_ines").await?;
    println!("removed: {}", left.deleted);
    // docs:end

    // docs:start list
    let mut after = 0;
    loop {
        let query = ListEventsQuery { after: Some(after), limit: Some(100) };
        let page = client.sessions().events(&session_id).list(&query).await?;
        for event in &page.data {
            println!("{} {}", event.sequence.unwrap_or_default(), event.type_name());
        }
        after = page.last_sequence;
        if !page.has_more {
            break;
        }
    }
    // docs:end

    // docs:start delete
    let deleted = client.sessions().delete(&session_id).await?;
    println!("deleted: {}", deleted.deleted);
    // docs:end
    Ok(())
}
