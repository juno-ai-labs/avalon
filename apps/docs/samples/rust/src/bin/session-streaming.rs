use rally::types::{Agent, CreateSessionRequest, Participant};
// docs:start
use futures_util::StreamExt;
use rally::types::{InputMessage, SessionEventData};
// docs:end

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    let client = rally::Client::from_env()?;
    let request = CreateSessionRequest::new(Agent::new("deepseek/deepseek-v4.1-flash-1214"))
        .with_participants([Participant::new("p_theo", "Theo")]);
    let session = client.sessions().create(&request).await?;

    // docs:start
    let message = InputMessage::new("Atlas, summarize the plan.").with_author("p_theo");
    let mut stream = client.sessions().events(&session.id).create_stream(&message.into()).await?;

    while let Some(event) = stream.next().await {
        match event?.data {
            SessionEventData::OutputTextDelta(delta) => print!("{}", delta.delta),
            SessionEventData::TurnCompleted(turn) => println!("\ncost: {}", turn.usage.cost),
            _ => {}
        }
    }
    // docs:end
    Ok(())
}
