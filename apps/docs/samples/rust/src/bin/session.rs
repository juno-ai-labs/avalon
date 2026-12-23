// docs:start create
use rally::types::{Addressing, Agent, CreateSessionRequest, Participant};
// docs:end
// docs:start message
use rally::types::{InputMessage, Item, Role, SessionEventData};
// docs:end

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    // docs:start create
    let client = rally::Client::from_env()?;

    let agent = Agent {
        addressing: Some(Addressing { agent_name: Some("Atlas".into()), ..Default::default() }),
        ..Agent::new("deepseek/deepseek-v4.1-flash-1214")
            .with_instructions("You help a small team plan their week.")
    };
    let request = CreateSessionRequest::new(agent)
        .with_participants([Participant::new("p_maya", "Maya"), Participant::new("p_theo", "Theo")]);
    let session = client.sessions().create(&request).await?;

    println!("{}", session.id);
    // docs:end

    // docs:start message
    let message = InputMessage::new("Atlas, what should we do first?").with_author("p_maya");
    let posted = client.sessions().events(&session.id).create(&message.into()).await?;

    for event in &posted.data {
        let SessionEventData::ItemDone(done) = &event.data else { continue };
        match &done.item {
            Item::Message(message) if message.role == Role::Assistant => println!("{}", message.text()),
            _ => {}
        }
    }
    // docs:end
    Ok(())
}
